/**
 * Frame analyzer, reasoning side: recompute every checksum (never trust the stored one), pair
 * requests with replies, run the checksum delta test, and rebuild masked bytes from constraints
 * (protocol constants, what a paired frame shows, 6to4 addresses, checksums, the Ethernet FCS).
 * A byte is filled only when one value is forced; anything else stays unknown and is said so.
 */
import { toolT } from '../../i18n/tool-text';
import { embeddedV4 } from '../misc/_ip';
import {
  allKnown,
  checksumMatches,
  coverIPv4,
  coverL4,
  expectedChecksum,
  fcsOf,
  fcsStored,
  k16,
  k8,
  onesSub,
  onesAdd,
  solveFcs,
  solveWord,
  structure,
  TPIDS,
  unknownCovered,
  unknownIn,
  type Coverage,
  type FcsMode,
  type Frame,
  type L3v4,
  type L3v6,
  type Structure,
} from './_frame-model';
import { fieldAt, fieldsOf } from './_frame-fields';

const T = toolT('frame-analyzer');

export type Confidence = 'certain' | 'probable';

export interface Fill {
  /** Index in the frame list. */
  frame: number;
  off: number;
  value: number;
  conf: Confidence;
  /** Localized reason. */
  why: string;
  /** Check that produced it (for cross-confirmation): "f<i>:<check id>", or ''. */
  source: string;
}

export type CheckId = 'ipv4' | 'l4' | 'fcs';
export type Verdict = 'ok' | 'altered' | 'unverifiable' | 'absent';

export interface Check {
  frame: number;
  id: CheckId;
  /** "IPv4 header", "ICMPv6 (pseudo-header IPv6)"... */
  name: string;
  stored: number | null;
  expected: number | null;
  verdict: Verdict;
  /** Unknown bytes still in its coverage. */
  missing: number;
  /** A masked byte was rebuilt from this check: agreeing with it proves nothing more. */
  basis: boolean;
}

export interface Pair {
  req: number;
  rep: number;
  kind: 'echo' | 'tcp' | 'udp' | 'arp';
  /** Request/reply orientation read from the types (true) or guessed from the order (false). */
  oriented: boolean;
  sameSegment: boolean;
}

export interface DeltaTest {
  req: number;
  rep: number;
  ckReq: number;
  ckRep: number;
  /** ck(req) − ck(rep), ones' complement. */
  delta: number;
  /** What the delta should be for a plain echo reply (0x0100 for ICMPv6, 0xf7ff for ICMPv4). */
  expected: number;
  /** Type of the reply that the delta implies (null when the request's word is unknown). */
  impliedType: number | null;
  ok: boolean;
}

export interface Result {
  frames: Frame[];
  structs: Structure[];
  fills: Fill[];
  checks: Check[];
  pairs: Pair[];
  deltas: DeltaTest[];
  /** "How I found it", in order. */
  trace: string[];
  /** Masked bytes still unknown: [frame index, offset]. */
  unresolved: [number, number][];
}

const hx = (n: number, w = 2) => `0x${n.toString(16).padStart(w, '0')}`;
const ETHERTYPES = [0x0800, 0x86dd, 0x0806, ...TPIDS];
const ECHO: Record<string, [number, number]> = { icmp: [8, 0], icmpv6: [128, 129] };
const MAX_ROUNDS = 12;

/** 0x0000 and 0xffff are both zero in ones' complement. */
const sameOnes = (a: number, b: number): boolean =>
  a === b || ((a === 0 || a === 0xffff) && (b === 0 || b === 0xffff));
/** A ones'-complement result as a word: the zero form whose high byte is the wanted type. */
const pickWord = (v: number, type: number): number =>
  (v === 0 || v === 0xffff) && type === 0 ? 0 : v;

class Solver {
  fills: Fill[] = [];
  /** Trace lines; a number is the index of a fill, worded at the end with the final structure. */
  trace: (string | number)[] = [];
  structs: Structure[] = [];
  pairs: Pair[] = [];
  deltas: DeltaTest[] = [];
  /** Checks a fill relied on: "f<i>:<id>". */
  basis = new Set<string>();
  /** Checks found contradicting their own frame: not used to solve. */
  distrust = new Set<string>();
  said = new Set<string>();

  constructor(
    readonly frames: Frame[],
    readonly fcsMode: FcsMode,
  ) {
    this.restructure();
  }

  restructure(): void {
    this.structs = this.frames.map((f) => structure(f, this.fcsMode));
  }

  traceText(): string[] {
    return this.trace.map((t) => {
      if (typeof t === 'string') return t;
      const fl = this.fills[t]!;
      return T('trace.fill', {
        frame: this.frames[fl.frame]!.no,
        off: fl.off,
        field: this.field(fl.frame, fl.off),
        value: hx(fl.value),
        why: fl.why,
      });
    });
  }

  say(text: string): void {
    if (this.said.has(text)) return;
    this.said.add(text);
    this.trace.push(text);
  }

  field(i: number, off: number): string {
    const r = fieldAt(fieldsOf(this.frames[i]!, this.structs[i]!), off);
    return r ? r.name : T('v.offset', { off });
  }

  /** Set a byte that was unknown. Returns false when it was known already. */
  set(i: number, off: number, value: number, conf: Confidence, why: string, source = ''): boolean {
    const f = this.frames[i]!;
    if (off < 0 || off >= f.bytes.length || f.known[off]) return false;
    f.bytes[off] = value & 0xff;
    f.known[off] = 1;
    this.fills.push({ frame: i, off, value: value & 0xff, conf, why, source });
    if (source) this.basis.add(source);
    this.trace.push(this.fills.length - 1);
    return true;
  }

  /** Set a 16-bit value byte by byte (known bytes must agree). */
  set16(i: number, off: number, v: number, conf: Confidence, why: string, source = ''): boolean {
    const a = this.set(i, off, v >> 8, conf, why, source);
    const b = this.set(i, off + 1, v & 0xff, conf, why, source);
    return a || b;
  }

  /** Is the value compatible with the known bytes at off? */
  fits(i: number, off: number, bytes: number[]): boolean {
    const f = this.frames[i]!;
    return bytes.every((b, j) => !f.known[off + j] || f.bytes[off + j] === b);
  }

  // ---------- rules ----------

  /** A masked EtherType / TPID: the only standard value the following bytes agree with. */
  ruleEtherType(i: number): boolean {
    const s = this.structs[i]!;
    if (s.stop !== 'etherType') return false;
    const f = this.frames[i]!;
    const off = s.etOff;
    const score = (et: number, at: number, depth: number): number => {
      if (et === 0x0800) {
        const v = k8(f, at);
        if (v === null || v < 0x45 || v > 0x4f) return 0;
        const tl = k16(f, at + 2);
        const n = f.bytes.length;
        return tl !== null && (at + tl === n || at + tl === n - 4 || (n <= 64 && at + tl < n))
          ? 2
          : 1;
      }
      if (et === 0x86dd) {
        const v = k8(f, at);
        if (v === null || v >> 4 !== 6) return 0;
        const pl = k16(f, at + 4);
        const n = f.bytes.length;
        return pl !== null && (at + 40 + pl === n || at + 40 + pl === n - 4) ? 2 : 1;
      }
      if (et === 0x0806) {
        const hdr = [0, 1, 8, 0, 6, 4];
        return hdr.every((b, j) => k8(f, at + j) === b) ? 2 : 0;
      }
      if (TPIDS.includes(et) && depth < 3) {
        const inner = k16(f, at + 2);
        if (inner === null || !ETHERTYPES.includes(inner)) return 0;
        return score(inner, at + 4, depth + 1);
      }
      return 0;
    };
    const cands = ETHERTYPES.filter((et) => this.fits(i, off, [et >> 8, et & 0xff]))
      .map((et) => ({ et, sc: score(et, off + 2, 0) }))
      .filter((c) => c.sc > 0);
    if (!cands.length) {
      this.say(T('trace.etherTypeNone', { frame: f.no, off }));
      return false;
    }
    const best = Math.max(...cands.map((c) => c.sc));
    const top = cands.filter((c) => c.sc === best);
    let pick: number | null = null;
    let conf: Confidence = best === 2 ? 'certain' : 'probable';
    let why = '';
    if (top.length === 1) {
      pick = top[0]!.et;
      why = TPIDS.includes(pick) ? T('why.tpid') : T('why.etherType', { et: hx(pick, 4) });
    } else if (top.every((c) => TPIDS.includes(c.et))) {
      // A VLAN tag for sure; which TPID is a convention: 0x8100 for a single (or inner) tag,
      // 0x88a8 for the outer tag of a QinQ stack.
      const inner = k16(f, off + 4);
      const qinq = inner !== null && TPIDS.includes(inner);
      pick = qinq ? 0x88a8 : 0x8100;
      conf = qinq ? 'probable' : conf;
      why = qinq ? T('why.tpidOuter') : T('why.tpid');
    }
    if (pick === null) {
      this.say(
        T('trace.etherTypeAmbiguous', {
          frame: f.no,
          list: top.map((c) => hx(c.et, 4)).join(', '),
        }),
      );
      return false;
    }
    return this.set16(i, off, pick, conf, why);
  }

  /** A masked Next Header / Protocol: the candidate whose upper-layer checksum is right. */
  ruleProtocol(i: number): boolean {
    const s = this.structs[i]!;
    const l3 = s.l3;
    if (s.stop !== 'protocol' || !l3 || l3.kind === 'arp') return false;
    const f = this.frames[i]!;
    const at = l3.kind === 'ipv4' ? l3.off + 9 : l3.nhOff;
    const upper = l3.kind === 'ipv4' ? l3.off + l3.hdrLen : l3.upper;
    const cands = l3.kind === 'ipv4' ? [1, 6, 17] : [58, 6, 17];
    const valid: number[] = [];
    let testable = 0;
    for (const p of cands) {
      const ck = p === 6 ? upper + 16 : p === 17 ? upper + 6 : upper + 2;
      if (ck + 2 > l3.end) continue;
      f.bytes[at] = p;
      f.known[at] = 1;
      const c = coverL4(f, l3, upper, l3.end, p, ck);
      const unknown = unknownCovered(f, c);
      f.known[at] = 0;
      f.bytes[at] = 0;
      if (unknown.length) continue;
      testable++;
      if (checksumMatches(k16(f, ck)!, expectedChecksum(c))) valid.push(p);
    }
    const name = (p: number) => ({ 1: 'ICMP', 6: 'TCP', 17: 'UDP', 58: 'ICMPv6' })[p] ?? `${p}`;
    if (valid.length === 1) {
      const p = valid[0]!;
      return this.set(
        i,
        at,
        p,
        'certain',
        T('why.protoChecksum', { proto: `${p} (${name(p)})` }),
        `f${i}:l4`,
      );
    }
    // No checksum decides: the shape of the upper layer.
    const t = k8(f, upper);
    let guess: number | null = null;
    if (
      l3.kind === 'ipv6' &&
      t !== null &&
      [1, 2, 3, 4, 128, 129, 133, 134, 135, 136, 137].includes(t)
    )
      guess = 58;
    else if (
      l3.kind === 'ipv4' &&
      t !== null &&
      [0, 3, 5, 8, 11].includes(t) &&
      k8(f, upper + 1) === 0
    )
      guess = 1;
    else if (k16(f, upper + 4) === l3.end - upper) guess = 17;
    if (guess !== null) {
      this.say(T('trace.protoShape', { frame: f.no, tested: testable }));
      return this.set(
        i,
        at,
        guess,
        'probable',
        T('why.protoShape', { proto: `${guess} (${name(guess)})` }),
      );
    }
    return false;
  }

  /** A masked IPv6 Payload Length: what the frame holds after the header. */
  ruleLength(i: number): boolean {
    const s = this.structs[i]!;
    const l3 = s.l3;
    if (!l3 || l3.kind !== 'ipv6' || !l3.endGuessed) return false;
    const f = this.frames[i]!;
    const n = f.bytes.length;
    const opts = [n - l3.off - 40];
    if (f.link !== 'ip' && !s.fcs && this.fcsMode === 'auto') opts.push(n - 4 - l3.off - 40);
    const fitting = opts.filter((v) => v >= 0 && this.fits(i, l3.off + 4, [v >> 8, v & 0xff]));
    if (!fitting.length) return false;
    const v = fitting[0]!;
    const conf: Confidence = fitting.length === 1 ? 'certain' : 'probable';
    return this.set16(
      i,
      l3.off + 4,
      v,
      conf,
      T(fitting.length === 1 ? 'why.length' : 'why.lengthNoFcs'),
    );
  }

  /** Copy across a request/reply pair what the protocol says must match (or be swapped). */
  rulePairs(): boolean {
    let changed = false;
    for (const p of this.pairs) {
      const A = p.req;
      const B = p.rep;
      const sa = this.structs[A]!;
      const sb = this.structs[B]!;
      const why = T('why.pair', { req: this.frames[A]!.no, rep: this.frames[B]!.no });
      const swapWhy = T('why.pairSwap', { req: this.frames[A]!.no, rep: this.frames[B]!.no });
      const copy = (oa: number, ob: number, len: number, conf: Confidence, w = why) => {
        for (let j = 0; j < len; j++) {
          const fa = this.frames[A]!;
          const fb = this.frames[B]!;
          if (fa.known[oa + j] && !fb.known[ob + j])
            changed = this.set(B, ob + j, fa.bytes[oa + j]!, conf, w) || changed;
          else if (fb.known[ob + j] && !fa.known[oa + j])
            changed = this.set(A, oa + j, fb.bytes[ob + j]!, conf, w) || changed;
        }
      };
      // Layer 2: same segment only.
      if (p.sameSegment && sa.etOff >= 0 && sb.etOff >= 0 && this.frames[A]!.link === 'ethernet') {
        copy(0, 6, 6, 'certain', swapWhy);
        copy(6, 0, 6, 'certain', swapWhy);
      }
      if (sa.tags.length === sb.tags.length) {
        sa.tags.forEach((t, j) => {
          copy(t.off, sb.tags[j]!.off, 2, 'certain');
          copy(t.off + 2, sb.tags[j]!.off + 2, 2, 'probable', T('why.pairVlan'));
        });
        if (sa.etOff >= 0 && sb.etOff >= 0) copy(sa.etOff, sb.etOff, 2, 'certain');
      }
      const la = sa.l3;
      const lb = sb.l3;
      if (!la || !lb || la.kind !== lb.kind) continue;
      if (la.kind === 'arp' && lb.kind === 'arp') {
        copy(la.off, lb.off, 6, 'certain');
        copy(la.off + 8, lb.off + 18, 6, 'certain', swapWhy); // reply target MAC = requester
        copy(la.off + 14, lb.off + 24, 4, 'certain', swapWhy); // reply target IP = requester IP
        copy(la.off + 24, lb.off + 14, 4, 'certain', swapWhy); // reply sender IP = asked IP
        continue;
      }
      if (la.kind === 'ipv6' && lb.kind === 'ipv6') {
        copy(la.off, lb.off, 4, 'probable', T('why.pairFlow'));
        copy(la.off + 4, lb.off + 4, 2, 'certain');
        copy(la.off + 6, lb.off + 6, 1, 'certain');
        copy(la.off + 8, lb.off + 24, 16, 'certain', swapWhy);
        copy(la.off + 24, lb.off + 8, 16, 'certain', swapWhy);
      } else if (la.kind === 'ipv4' && lb.kind === 'ipv4') {
        copy(la.off, lb.off, 1, 'certain');
        copy(la.off + 2, lb.off + 2, 2, 'certain');
        copy(la.off + 9, lb.off + 9, 1, 'certain');
        copy(la.off + 12, lb.off + 16, 4, 'certain', swapWhy);
        copy(la.off + 16, lb.off + 12, 4, 'certain', swapWhy);
      }
      const a4 = sa.l4;
      const b4 = sb.l4;
      if (!a4 || !b4 || a4.kind !== b4.kind) continue;
      if (p.kind === 'echo') {
        const [tq, tr] = ECHO[a4.kind]!;
        // With both checksums known the delta test proves the Type; otherwise pairing suggests it.
        const fa = this.frames[A]!;
        const fb = this.frames[B]!;
        if (p.oriented && (k16(fa, a4.ck) === null || k16(fb, b4.ck) === null)) {
          changed = this.set(A, a4.off, tq, 'probable', T('why.echoType', { type: tq })) || changed;
          changed = this.set(B, b4.off, tr, 'probable', T('why.echoType', { type: tr })) || changed;
        }
        changed = this.set(A, a4.off + 1, 0, 'certain', T('why.echoCode')) || changed;
        changed = this.set(B, b4.off + 1, 0, 'certain', T('why.echoCode')) || changed;
        const len = Math.min(a4.end - a4.off, b4.end - b4.off) - 4;
        copy(a4.off + 4, b4.off + 4, len, 'certain', T('why.echoMirror'));
      } else if (p.kind === 'tcp' || p.kind === 'udp') {
        copy(a4.off, b4.off + 2, 2, 'certain', swapWhy);
        copy(a4.off + 2, b4.off, 2, 'certain', swapWhy);
      }
    }
    return changed;
  }

  /**
   * The delta test: in an echo pair, every 16-bit word covered by the checksum is the same in the
   * request and the reply (addresses only swap places) except Type/Code. A word that goes up by
   * Δ makes the checksum go down by Δ, so ck(req) − ck(reply) = word(reply) − word(req):
   * 0x0100 for ICMPv6 128 → 129, 0xf7ff (−0x0800) for ICMPv4 8 → 0.
   */
  ruleDelta(): boolean {
    let changed = false;
    for (const p of this.pairs) {
      if (p.kind !== 'echo') continue;
      const fa = this.frames[p.req]!;
      const fb = this.frames[p.rep]!;
      const a4 = this.structs[p.req]!.l4;
      const b4 = this.structs[p.rep]!.l4;
      if (!a4 || !b4) continue;
      const [tq, tr] = ECHO[a4.kind]!;
      const expected = onesSub(tr << 8, tq << 8);
      const ckA = k16(fa, a4.ck);
      const ckB = k16(fb, b4.ck);
      const wA = k16(fa, a4.off);
      const wB = k16(fb, b4.off);
      if (ckA !== null && ckB !== null) {
        const delta = onesSub(ckA, ckB);
        const implied = wA !== null ? pickWord(onesAdd(wA, delta), tr) : null;
        const impliedType = implied === null ? null : implied >> 8;
        const key = `${p.req}:${p.rep}`;
        if (!this.deltas.some((d) => `${d.req}:${d.rep}` === key)) {
          const ok = sameOnes(delta, expected);
          this.deltas.push({
            req: p.req,
            rep: p.rep,
            ckReq: ckA,
            ckRep: ckB,
            delta,
            expected,
            impliedType,
            ok,
          });
          this.say(
            T(ok ? 'trace.deltaOk' : 'trace.deltaOff', {
              req: fa.no,
              rep: fb.no,
              a: hx(ckA, 4),
              b: hx(ckB, 4),
              delta: hx(delta, 4),
              expected: hx(expected, 4),
            }),
          );
        }
        // The reply's Type/Code word from the request's and the delta.
        if (implied !== null && wB === null && implied >> 8 === tr) {
          changed =
            this.set16(
              p.rep,
              b4.off,
              implied,
              'certain',
              T('why.delta', { delta: hx(delta, 4) }),
            ) || changed;
        }
        // The request's word from the reply's.
        if (wB !== null && wA === null) {
          const back = pickWord(onesSub(wB, delta), tq);
          if (back >> 8 === tq)
            changed =
              this.set16(p.req, a4.off, back, 'certain', T('why.delta', { delta: hx(delta, 4) })) ||
              changed;
        }
      } else if (wA !== null && wB !== null && (ckA === null) !== (ckB === null)) {
        // One checksum masked: it follows from the other one and the Type/Code change.
        const d = onesSub(wB, wA);
        if (ckA !== null) {
          const v = onesSub(ckA, d);
          const src = `f${p.req}:l4`;
          changed =
            this.set16(
              p.rep,
              b4.ck,
              v,
              'probable',
              T('why.deltaChecksum', { other: fa.no, delta: hx(d, 4) }),
              src,
            ) || changed;
        } else if (ckB !== null) {
          const v = onesAdd(ckB, d);
          const src = `f${p.rep}:l4`;
          changed =
            this.set16(
              p.req,
              a4.ck,
              v,
              'probable',
              T('why.deltaChecksum', { other: fb.no, delta: hx(d, 4) }),
              src,
            ) || changed;
        }
      }
    }
    return changed;
  }

  /** A 6to4 address (2002:V4ADDR::/48) whose embedded IPv4 matches one IPv4 address seen elsewhere. */
  rule6to4(): boolean {
    const v4s = new Set<number>();
    this.frames.forEach((f, i) => {
      const l3 = this.structs[i]!.l3;
      const take = (o: number) => {
        if (allKnown(f, o, 4))
          v4s.add(
            ((f.bytes[o]! << 24) |
              (f.bytes[o + 1]! << 16) |
              (f.bytes[o + 2]! << 8) |
              f.bytes[o + 3]!) >>>
              0,
          );
      };
      if (l3?.kind === 'ipv4') {
        take(l3.off + 12);
        take(l3.off + 16);
      } else if (l3?.kind === 'arp') {
        take(l3.off + 14);
        take(l3.off + 24);
      }
    });
    let changed = false;
    this.frames.forEach((f, i) => {
      const l3 = this.structs[i]!.l3;
      if (l3?.kind !== 'ipv6') return;
      for (const a of [l3.off + 8, l3.off + 24]) {
        if (k8(f, a) !== 0x20 || k8(f, a + 1) !== 0x02) continue;
        const holes = unknownIn(f, a + 2, 4);
        if (!holes.length) continue;
        const local = new Set(v4s);
        // The interface ID often repeats the IPv4 address (2002:c000:203::c000:203).
        if (allKnown(f, a + 12, 4))
          local.add(
            ((f.bytes[a + 12]! << 24) |
              (f.bytes[a + 13]! << 16) |
              (f.bytes[a + 14]! << 8) |
              f.bytes[a + 15]!) >>>
              0,
          );
        const fit = [...local].filter((v) =>
          this.fits(i, a + 2, [v >>> 24, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]),
        );
        if (fit.length !== 1) continue;
        const v = fit[0]!;
        const dotted = `${v >>> 24}.${(v >>> 16) & 0xff}.${(v >>> 8) & 0xff}.${v & 0xff}`;
        const bytes = [v >>> 24, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
        bytes.forEach((b, j) => {
          changed =
            this.set(i, a + 2 + j, b, 'probable', T('why.sixToFour', { v4: dotted })) || changed;
        });
      }
    });
    return changed;
  }

  /** Coverages of one frame's checks. */
  coverages(i: number): { id: CheckId; name: string; c: Coverage | null }[] {
    const f = this.frames[i]!;
    const s = this.structs[i]!;
    const out: { id: CheckId; name: string; c: Coverage | null }[] = [];
    const l3 = s.l3;
    if (l3?.kind === 'ipv4') out.push({ id: 'ipv4', name: T('check.ipv4'), c: coverIPv4(f, l3) });
    if (s.l4 && l3 && l3.kind !== 'arp') {
      const l4 = s.l4;
      const proto = { icmp: 1, icmpv6: 58, tcp: 6, udp: 17 }[l4.kind];
      const name = T(
        l4.kind === 'icmp' || l4.kind === 'icmpv6'
          ? `check.${l4.kind}`
          : `check.${l4.kind}${l3.kind === 'ipv6' ? '6' : '4'}`,
      );
      out.push({ id: 'l4', name, c: coverL4(f, l3 as L3v4 | L3v6, l4.off, l4.end, proto, l4.ck) });
    }
    if (s.fcs) out.push({ id: 'fcs', name: T('check.fcs'), c: null });
    return out;
  }

  /** Solve a masked byte (or a masked checksum) from one checksum, or from the FCS. */
  ruleChecksums(): boolean {
    let changed = false;
    this.frames.forEach((f, i) => {
      for (const { id, name, c } of this.coverages(i)) {
        const src = `f${i}:${id}`;
        if (this.distrust.has(src)) continue;
        if (id === 'fcs') {
          const n = f.bytes.length;
          const holes = unknownIn(f, 0, n - 4);
          const fcsHoles = unknownIn(f, n - 4, 4);
          if (!holes.length && fcsHoles.length) {
            const v = fcsOf(f);
            [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24].forEach((b, j) => {
              changed =
                this.set(i, n - 4 + j, b, 'probable', T('why.fcsRecomputed'), src) || changed;
            });
          } else if (holes.length && !fcsHoles.length && holes.length <= 4) {
            const vals = solveFcs(f, holes);
            if (vals) {
              holes.forEach((p, j) => {
                changed =
                  this.set(
                    i,
                    p,
                    vals[j]!,
                    'probable',
                    T('why.fcsSolved', { n: holes.length }),
                    src,
                  ) || changed;
              });
            }
          }
          continue;
        }
        if (!c) continue;
        const unknown = unknownCovered(f, c);
        if (!unknown.length) continue;
        const ckUnknown = unknownIn(f, c.ck, 2);
        if (ckUnknown.length && unknown.every((p) => p === c.ck || p === c.ck + 1)) {
          // Only the checksum is masked: recompute it.
          changed =
            this.set16(
              i,
              c.ck,
              expectedChecksum(c),
              'probable',
              T('why.checksumRecomputed', { check: name }),
              src,
            ) || changed;
          continue;
        }
        if (ckUnknown.length) continue;
        const sol = solveWord(f, c);
        if (!sol) continue;
        const hiPos = c.pos[sol.word * 2]!;
        const loPos = c.pos[sol.word * 2 + 1] ?? -1;
        const ok = sol.values.filter(
          (v) =>
            (hiPos < 0 || !f.known[hiPos] || f.bytes[hiPos] === v >> 8) &&
            (loPos < 0 || !f.known[loPos] || f.bytes[loPos] === (v & 0xff)),
        );
        if (ok.length === 0) {
          this.distrust.add(src);
          this.say(T('trace.contradiction', { frame: f.no, check: name }));
          continue;
        }
        if (ok.length > 1) continue;
        const v = ok[0]!;
        const half = (hiPos >= 0 && f.known[hiPos]) || (loPos >= 0 && f.known[loPos]);
        const why = T(half ? 'why.checksumSolvedHalf' : 'why.checksumSolved', { check: name });
        if (hiPos >= 0) changed = this.set(i, hiPos, v >> 8, 'probable', why, src) || changed;
        if (loPos >= 0) changed = this.set(i, loPos, v & 0xff, 'probable', why, src) || changed;
      }
    });
    return changed;
  }

  // ---------- pairing ----------

  findPairs(): void {
    const cand: (Pair & { score: number })[] = [];
    const n = this.frames.length;
    for (let a = 0; a < n; a++)
      for (let b = a + 1; b < n; b++) {
        const p = this.pairOf(a, b);
        if (p) cand.push(p);
      }
    cand.sort((x, y) => y.score - x.score || x.req - y.req);
    const used = new Set<number>();
    const pairs: Pair[] = [];
    for (const c of cand) {
      if (used.has(c.req) || used.has(c.rep)) continue;
      used.add(c.req);
      used.add(c.rep);
      pairs.push({
        req: c.req,
        rep: c.rep,
        kind: c.kind,
        oriented: c.oriented,
        sameSegment: c.sameSegment,
      });
    }
    for (const p of pairs) {
      if (this.pairs.some((q) => q.req === p.req && q.rep === p.rep)) continue;
      this.say(
        T(p.oriented ? 'trace.pair' : 'trace.pairOrder', {
          req: this.frames[p.req]!.no,
          rep: this.frames[p.rep]!.no,
          kind: p.kind,
        }),
      );
    }
    this.pairs = pairs;
  }

  /** Agreeing known bytes between two ranges, or -1 on a conflict. */
  agree(a: number, oa: number, b: number, ob: number, len: number): number {
    const fa = this.frames[a]!;
    const fb = this.frames[b]!;
    if (oa + len > fa.bytes.length || ob + len > fb.bytes.length) return -1;
    let n = 0;
    for (let j = 0; j < len; j++) {
      if (!fa.known[oa + j] || !fb.known[ob + j]) continue;
      if (fa.bytes[oa + j] !== fb.bytes[ob + j]) return -1;
      n++;
    }
    return n;
  }

  pairOf(a: number, b: number): (Pair & { score: number }) | null {
    const sa = this.structs[a]!;
    const sb = this.structs[b]!;
    const la = sa.l3;
    const lb = sb.l3;
    if (!la || !lb || la.kind !== lb.kind) return null;
    // Different VLANs: not the same conversation.
    if (sa.tags.length !== sb.tags.length) return null;
    for (let j = 0; j < sa.tags.length; j++) {
      const va = k16(this.frames[a]!, sa.tags[j]!.off + 2);
      const vb = k16(this.frames[b]!, sb.tags[j]!.off + 2);
      if (va !== null && vb !== null && (va & 0xfff) !== (vb & 0xfff)) return null;
    }
    let score = 0;
    if (la.kind === 'arp' && lb.kind === 'arp') {
      const opA = k16(this.frames[a]!, la.off + 6);
      const opB = k16(this.frames[b]!, lb.off + 6);
      let [q, r] = [a, b];
      if (opA === 2 || opB === 1) [q, r] = [b, a];
      const lq = this.structs[q]!.l3!;
      const lr = this.structs[r]!.l3!;
      const x = this.agree(q, lq.off + 24, r, lr.off + 14, 4);
      const y = this.agree(q, lq.off + 14, r, lr.off + 24, 4);
      if (x < 0 || y < 0 || x + y < 4) return null;
      return {
        req: q,
        rep: r,
        kind: 'arp',
        oriented: opA !== null || opB !== null,
        sameSegment: true,
        score: x + y,
      };
    }
    const addrOff = la.kind === 'ipv4' ? [12, 16, 4] : [8, 24, 16];
    const [so, dO, alen] = addrOff as [number, number, number];
    const x = this.agree(a, la.off + so, b, lb.off + dO, alen);
    const y = this.agree(a, la.off + dO, b, lb.off + so, alen);
    if (x < 0 || y < 0) return null;
    score += x + y;
    const a4 = sa.l4;
    const b4 = sb.l4;
    let kind: Pair['kind'];
    let oriented = false;
    let req = a;
    let rep = b;
    if (!a4 || !b4) {
      // One upper layer still unreadable (a masked Next Header...): pair on the IP layer alone,
      // which is enough to copy the masked header bytes across; the next round sees both.
      const known = a4 ?? b4;
      if (!known || la.end - la.off !== lb.end - lb.off || x + y < alen) return null;
      const kf = a4 ? a : b;
      if (known.kind === 'icmp' || known.kind === 'icmpv6') {
        const [tq, tr] = ECHO[known.kind]!;
        const t = k8(this.frames[kf]!, known.off);
        if (t !== tq && t !== tr) return null;
        kind = 'echo';
        oriented = true;
        if ((t === tq) !== (kf === a)) [req, rep] = [b, a];
      } else kind = known.kind;
    } else if (a4.kind !== b4.kind) return null;
    else if (a4.kind === 'icmp' || a4.kind === 'icmpv6') {
      const [tq, tr] = ECHO[a4.kind]!;
      const ta = k8(this.frames[a]!, a4.off);
      const tb = k8(this.frames[b]!, b4.off);
      if (ta !== null && ta !== tq && ta !== tr) return null;
      if (tb !== null && tb !== tq && tb !== tr) return null;
      if (ta !== null && tb !== null && ta === tb) return null;
      if (a4.end - a4.off !== b4.end - b4.off) return null;
      const body = this.agree(a, a4.off + 4, b, b4.off + 4, a4.end - a4.off - 4);
      if (body < 0) return null;
      const idseq = this.agree(a, a4.off + 4, b, b4.off + 4, 4);
      if (idseq < 2) return null;
      score += body;
      kind = 'echo';
      if (ta === tr || tb === tq) [req, rep] = [b, a];
      oriented = ta !== null || tb !== null;
    } else {
      const pa = this.agree(a, a4.off, b, b4.off + 2, 2);
      const pb = this.agree(a, a4.off + 2, b, b4.off, 2);
      if (pa < 2 || pb < 2) return null;
      score += pa + pb;
      kind = a4.kind;
    }
    if (score < 6) return null;
    // Same segment when the MAC addresses swap too (a router would put its own).
    let sameSegment = false;
    if (this.frames[a]!.link === 'ethernet' && this.frames[b]!.link === 'ethernet') {
      const m1 = this.agree(req, 0, rep, 6, 6);
      const m2 = this.agree(req, 6, rep, 0, 6);
      sameSegment = m1 >= 0 && m2 >= 0 && (m1 === 6 || m2 === 6);
    }
    return { req, rep, kind, oriented, sameSegment, score };
  }

  // ---------- driver ----------

  run(): void {
    this.frames.forEach((f) => {
      const masked = f.masked.reduce((s, v) => s + v, 0);
      this.say(T('trace.frame', { frame: f.no, len: f.bytes.length, masked }));
    });
    for (let round = 0; round < MAX_ROUNDS; round++) {
      let changed = false;
      for (let i = 0; i < this.frames.length; i++) {
        changed = this.ruleEtherType(i) || changed;
        this.restructure();
        changed = this.ruleLength(i) || changed;
        this.restructure();
        changed = this.ruleProtocol(i) || changed;
        this.restructure();
      }
      this.findPairs();
      changed = this.ruleDelta() || changed;
      this.restructure();
      changed = this.rulePairs() || changed;
      this.restructure();
      changed = this.rule6to4() || changed;
      this.restructure();
      if (!changed) changed = this.ruleChecksums();
      this.restructure();
      if (!changed) break;
    }
    this.findPairs();
    this.ruleDelta();
  }

  checks(): Check[] {
    const out: Check[] = [];
    this.frames.forEach((f, i) => {
      for (const { id, name, c } of this.coverages(i)) {
        const basis = this.basis.has(`f${i}:${id}`);
        if (id === 'fcs') {
          const n = f.bytes.length;
          const missing = unknownIn(f, 0, n).length;
          const stored = fcsStored(f);
          const expected = unknownIn(f, 0, n - 4).length ? null : fcsOf(f);
          const verdict: Verdict =
            stored === null || expected === null
              ? 'unverifiable'
              : stored === expected
                ? 'ok'
                : 'altered';
          out.push({ frame: i, id, name, stored, expected, verdict, missing, basis });
          continue;
        }
        if (!c) continue;
        const missing = unknownCovered(f, c).length;
        const stored = k16(f, c.ck);
        const ckHoles = unknownIn(f, c.ck, 2).length;
        const expected = missing - ckHoles > 0 ? null : expectedChecksum(c);
        const s = this.structs[i]!;
        let verdict: Verdict;
        if (stored === 0 && s.l4?.kind === 'udp' && s.l3?.kind === 'ipv4' && id === 'l4')
          verdict = 'absent';
        else if (stored === null || expected === null) verdict = 'unverifiable';
        else verdict = checksumMatches(stored, expected) ? 'ok' : 'altered';
        out.push({ frame: i, id, name, stored, expected, verdict, missing, basis });
      }
    });
    return out;
  }

  /** A fill a checksum produced becomes certain when another, independent check confirms it. */
  confirm(checks: Check[]): void {
    for (const fl of this.fills) {
      if (fl.conf !== 'probable') continue;
      const others = checks.filter(
        (c) =>
          c.frame === fl.frame &&
          `f${c.frame}:${c.id}` !== fl.source &&
          c.missing === 0 &&
          this.covers(c, fl.off),
      );
      const good = others.find((c) => c.verdict === 'ok');
      const bad = others.find((c) => c.verdict === 'altered');
      if (good && !bad) {
        fl.conf = 'certain';
        this.say(
          T('trace.confirmed', {
            frame: this.frames[fl.frame]!.no,
            off: fl.off,
            value: hx(fl.value),
            check: good.name,
          }),
        );
      }
    }
  }

  covers(c: Check, off: number): boolean {
    if (c.id === 'fcs') return true;
    const cov = this.coverages(c.frame).find((x) => x.id === c.id)?.c;
    return !!cov && cov.pos.includes(off);
  }
}

export function solve(frames: Frame[], fcsMode: FcsMode): Result {
  const s = new Solver(frames, fcsMode);
  s.run();
  const checks = s.checks();
  s.confirm(checks);
  for (const c of checks) {
    if (c.verdict !== 'altered') continue;
    s.say(
      T('trace.altered', {
        frame: frames[c.frame]!.no,
        check: c.name,
        stored: hx(c.stored ?? 0, c.id === 'fcs' ? 8 : 4),
        expected: hx(c.expected ?? 0, c.id === 'fcs' ? 8 : 4),
      }),
    );
  }
  const unresolved: [number, number][] = [];
  frames.forEach((f, i) => {
    for (let o = 0; o < f.bytes.length; o++)
      if (f.masked[o] && !f.known[o]) unresolved.push([i, o]);
  });
  for (const [i, o] of unresolved)
    s.say(T('trace.unresolved', { frame: frames[i]!.no, off: o, field: s.field(i, o) }));
  return {
    frames,
    structs: s.structs,
    fills: s.fills,
    checks,
    pairs: s.pairs,
    deltas: s.deltas,
    trace: s.traceText(),
    unresolved,
  };
}

/** Field name of an offset, for display. */
export function fieldName(r: Result, i: number, off: number): string {
  const x = fieldAt(fieldsOf(r.frames[i]!, r.structs[i]!), off);
  return x ? x.name : T('v.offset', { off });
}

/** IPv6 addresses of a frame that carry an IPv4 address (6to4, Teredo, mapped...). */
export function embedded(r: Result, i: number): { addr: number; label: string; v4: string }[] {
  const f = r.frames[i]!;
  const l3 = r.structs[i]!.l3;
  if (l3?.kind !== 'ipv6') return [];
  const out: { addr: number; label: string; v4: string }[] = [];
  for (const a of [l3.off + 8, l3.off + 24]) {
    if (!allKnown(f, a, 16)) continue;
    let v = 0n;
    for (let j = 0; j < 16; j++) v = (v << 8n) | BigInt(f.bytes[a + j]!);
    for (const e of embeddedV4(v)) {
      const x = e.v4 >>> 0;
      out.push({
        addr: a,
        label: e.label,
        v4: `${x >>> 24}.${(x >>> 16) & 0xff}.${(x >>> 8) & 0xff}.${x & 0xff}`,
      });
    }
  }
  return out;
}
