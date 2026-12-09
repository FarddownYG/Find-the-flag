/**
 * Custom operations: a JS function body written by the user, run in the JavaScript
 * deobfuscator's sandbox (tools/forensics/_js-deobf-run.ts): a dedicated worker started for that
 * one run, with every way out (fetch, XHR, WebSocket, importScripts, sendBeacon, workers,
 * IndexedDB, Cache storage, postMessage…) replaced by a recorded stub, killed from outside once
 * its time is up. The code never runs on the page or in the recipe worker.
 *
 * The body runs as `function (input, text, params)`: `input` is a Uint8Array, `text` its UTF-8
 * reading, `params` the parameter values. It returns a string or bytes (Uint8Array / number[]).
 * In and out, data cross as hex inside the script text and its completion value, so nothing but
 * strings ever leaves the sandbox; the hex is checked here before it is used.
 */
import { ToolError } from '../core/errors';
import { fromHex, toHex, utf8Decode, utf8Encode } from '../lib/bytes';
import type { SandboxResult, SandboxRunOptions } from '../tools/forensics/_js-deobf-run';
import type { AnyOp, CustomOpDef, CustomParam, ParamSpec, ParamSpecs, ParamValues } from './types';

export type SandboxRunner = (code: string, opts: SandboxRunOptions) => Promise<SandboxResult>;

/** Hard limit for one run of a custom operation. */
export const CUSTOM_TIMEOUT_MS = 3000;

export const CUSTOM_LIMITS = {
  code: 100_000,
  name: 80,
  group: 40,
  params: 12,
  key: 32,
  value: 2000,
  choices: 20,
} as const;

const ID_RE = /^custom-[a-z0-9]+(-[a-z0-9]+)*$/;
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const customId = (name: string): string =>
  `custom-${
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'op'
  }`;

/** Problems with a custom operation definition ([] when it is usable). */
export function checkCustomOp(def: CustomOpDef): string[] {
  const errors: string[] = [];
  if (!ID_RE.test(def.id)) errors.push(`id "${def.id}" must look like custom-my-op`);
  if (!def.name.trim() || def.name.length > CUSTOM_LIMITS.name)
    errors.push('name: 1 to 80 characters');
  if (def.group.length > CUSTOM_LIMITS.group) errors.push('group: at most 40 characters');
  if (def.code.length > CUSTOM_LIMITS.code) errors.push('code: at most 100 000 characters');
  if (def.params.length > CUSTOM_LIMITS.params) errors.push('at most 12 parameters');
  const seen = new Set<string>();
  for (const p of def.params) {
    if (!KEY_RE.test(p.key) || p.key.length > CUSTOM_LIMITS.key)
      errors.push(`parameter "${p.key}": letters, digits and _ only`);
    if (seen.has(p.key)) errors.push(`parameter "${p.key}" is declared twice`);
    seen.add(p.key);
    if (p.default.length > CUSTOM_LIMITS.value)
      errors.push(`parameter "${p.key}": default too long`);
    if (p.type === 'select' && !(p.choices?.length && p.choices.length <= CUSTOM_LIMITS.choices))
      errors.push(`parameter "${p.key}": a list needs 1 to 20 choices`);
  }
  return errors;
}

function paramSpec(p: CustomParam): ParamSpec {
  switch (p.type) {
    case 'number': {
      const n = Number(p.default);
      return { type: 'number', label: p.key, default: Number.isFinite(n) ? n : 0 };
    }
    case 'bool':
      return { type: 'bool', label: p.key, default: p.default === 'true' };
    case 'select': {
      const choices = p.choices?.length ? p.choices : [''];
      return {
        type: 'select',
        label: p.key,
        choices,
        default: choices.includes(p.default) ? p.default : choices[0]!,
      };
    }
    default:
      return { type: 'text', label: p.key, default: p.default };
  }
}

/**
 * The script the sandbox runs: decode the input, call the user's body, hand back the output as
 * "t" + hex (it returned text) or "b" + hex (bytes) as the completion value. Only hex digits and
 * the user's own code are spliced in, so no input can change the wrapper.
 */
export function buildScript(code: string, input: Uint8Array, params: ParamValues): string {
  return `(function () {
  'use strict';
  var H = '0123456789abcdef';
  function unhex(s) {
    var o = new Uint8Array(s.length >> 1);
    for (var i = 0; i < o.length; i++) o[i] = parseInt(s.substr(i * 2, 2), 16);
    return o;
  }
  function hex(b) {
    var p = new Array(b.length);
    for (var i = 0; i < b.length; i++) p[i] = H[b[i] >> 4] + H[b[i] & 15];
    return p.join('');
  }
  function utf8dec(b) {
    var s = '', i = 0;
    while (i < b.length) {
      var c = b[i++], n = 0, cp = 0xfffd;
      if (c < 0x80) cp = c;
      else if (c >= 0xc2 && c < 0xe0) { n = 1; cp = c & 31; }
      else if (c >= 0xe0 && c < 0xf0) { n = 2; cp = c & 15; }
      else if (c >= 0xf0 && c < 0xf5) { n = 3; cp = c & 7; }
      for (var k = 0; k < n; k++) {
        if (i >= b.length || (b[i] & 0xc0) !== 0x80) { cp = 0xfffd; break; }
        cp = (cp << 6) | (b[i++] & 63);
      }
      s += String.fromCodePoint(cp > 0x10ffff ? 0xfffd : cp);
    }
    return s;
  }
  function utf8enc(s) {
    var o = [];
    for (var i = 0; i < s.length; i++) {
      var cp = s.codePointAt(i);
      if (cp > 0xffff) i++;
      if (cp < 0x80) o.push(cp);
      else if (cp < 0x800) o.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
      else if (cp < 0x10000) o.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      else o.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    }
    return o;
  }
  var input = unhex('${toHex(input)}');
  var params = JSON.parse(utf8dec(unhex('${toHex(utf8Encode(JSON.stringify(params)))}')));
  var out = (function (input, text, params) {
${code}
  })(input, utf8dec(input), params);
  if (typeof out === 'string') return 't' + hex(utf8enc(out));
  if (out instanceof Uint8Array || Array.isArray(out)) {
    return 'b' + hex(Uint8Array.from(out, function (v) { return Number(v) & 255; }));
  }
  throw new TypeError('the operation must return a string or bytes (Uint8Array or number[]), got ' + (out === null ? 'null' : typeof out));
})()`;
}

/** Read what the sandbox gave back. Throws a ToolError describing why there is no output. */
export function readSandboxResult(res: SandboxResult): { bytes: Uint8Array; text: boolean } {
  if (res.failure) throw new ToolError(`Sandbox: ${res.failure}`);
  if (res.timedOut) {
    throw new ToolError(`Stopped after ${CUSTOM_TIMEOUT_MS / 1000} s (infinite loop?)`);
  }
  const blocked = res.events.filter((e) => e.kind === 'sink');
  if (blocked.length) {
    const what = blocked
      .slice(0, 5)
      .map((e) => `${e.name}${e.detail ? ` ${e.detail.slice(0, 120)}` : ''}`)
      .join('; ');
    throw new ToolError(
      `Blocked by the sandbox: ${what}. Custom operations have no network, storage or page access.`,
    );
  }
  if (res.scriptError) throw new ToolError(res.scriptError);
  const r = res.result;
  if (!/^[tb](?:[0-9a-f]{2})*$/.test(r)) throw new ToolError('Sandbox: unreadable result');
  return { bytes: fromHex(r.slice(1)), text: r[0] === 't' };
}

/**
 * The operation a custom definition stands for. `approved` false: it is listed and kept in the
 * recipe, but refuses to run until the user has read its code (a shared recipe).
 */
export function customOp(def: CustomOpDef, sandbox: SandboxRunner, approved: boolean): AnyOp {
  const params: ParamSpecs = {};
  for (const p of def.params) params[p.key] = paramSpec(p);
  return {
    id: def.id,
    name: def.name,
    category: 'custom',
    description: def.group,
    params,
    custom: true,
    async run(input, values) {
      if (!approved) {
        throw new ToolError(
          'Custom operation not approved: read its code, then approve it to run it.',
        );
      }
      const res = await sandbox(buildScript(def.code, input, values), {
        timeoutMs: CUSTOM_TIMEOUT_MS,
        graceMs: 0,
      });
      const { bytes, text } = readSandboxResult(res);
      return text ? utf8Decode(bytes) : bytes;
    },
  };
}
