/**
 * Bakes a recipe: runs its steps in order on the input, each on the previous step's output.
 * A disabled step passes its input through. A step that throws is reported (with its message)
 * and the steps after it are marked skipped: the recipe itself is never changed, and the output
 * is that of the last step that ran.
 */
import { utf8Encode } from '../lib/bytes';
import { BUILTIN_OPS } from './ops';
import { customOp, type SandboxRunner } from './custom';
import type {
  AnyOp,
  BakeResult,
  CustomOpDef,
  ParamSpecs,
  ParamValues,
  Recipe,
  StepResult,
} from './types';

const BUILTIN = new Map(BUILTIN_OPS.map((op) => [op.id, op]));

export const builtinOp = (id: string): AnyOp | undefined => BUILTIN.get(id);

export type OpResolver = (id: string) => AnyOp | undefined;

/** Built-ins first, then the recipe's custom operations (approved ones run, others refuse). */
export function makeResolver(
  custom: readonly CustomOpDef[],
  sandbox: SandboxRunner,
  approved: ReadonlySet<string>,
): OpResolver {
  const own = new Map(custom.map((d) => [d.id, customOp(d, sandbox, approved.has(d.id))]));
  return (id) => BUILTIN.get(id) ?? own.get(id);
}

/** The declared parameters, each taken from `given` when it has the right type, else its default. */
export function normalizeParams(spec: ParamSpecs, given: ParamValues | undefined): ParamValues {
  const out: ParamValues = {};
  for (const [key, s] of Object.entries(spec)) {
    const v = given?.[key];
    switch (s.type) {
      case 'number': {
        let n = typeof v === 'number' && Number.isFinite(v) ? v : s.default;
        if (s.min !== undefined) n = Math.max(s.min, n);
        if (s.max !== undefined) n = Math.min(s.max, n);
        out[key] = n;
        break;
      }
      case 'bool':
        out[key] = typeof v === 'boolean' ? v : s.default;
        break;
      case 'select':
        out[key] = typeof v === 'string' && s.choices.includes(v) ? v : s.default;
        break;
      default:
        out[key] = typeof v === 'string' ? v : s.default;
    }
  }
  return out;
}

export interface BakeOptions {
  /**
   * Keep at most this many bytes of each intermediate output (the full length is still
   * reported). The final output is always whole.
   */
  previewBytes?: number;
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export async function bake(
  recipe: Recipe,
  input: Uint8Array,
  resolve: OpResolver,
  opts: BakeOptions = {},
): Promise<BakeResult> {
  const started = now();
  const cap = opts.previewBytes ?? Infinity;
  const steps: StepResult[] = [];
  let current = input;
  let currentIsText = false;
  let failedAt = -1;
  let lastRan = -1;

  for (let i = 0; i < recipe.steps.length; i++) {
    const step = recipe.steps[i]!;
    if (failedAt >= 0) {
      steps.push({ status: 'skipped', output: null, length: 0, text: false, error: '', ms: 0 });
      continue;
    }
    if (step.disabled) {
      steps.push({
        status: 'disabled',
        output: null,
        length: current.length,
        text: currentIsText,
        error: '',
        ms: 0,
      });
      continue;
    }
    const t0 = now();
    const op = resolve(step.op);
    try {
      if (!op) throw new Error(`Unknown operation "${step.op}"`);
      const raw = await op.run(current, normalizeParams(op.params, step.params));
      current = typeof raw === 'string' ? utf8Encode(raw) : raw;
      currentIsText = typeof raw === 'string';
      lastRan = i;
      steps.push({
        status: 'ok',
        output: current,
        length: current.length,
        text: currentIsText,
        error: '',
        ms: Math.round(now() - t0),
      });
    } catch (e) {
      failedAt = i;
      steps.push({
        status: 'error',
        output: null,
        length: 0,
        text: false,
        error: e instanceof Error ? e.message || e.name : String(e),
        ms: Math.round(now() - t0),
      });
    }
  }

  // Cut the intermediate outputs (the final one stays whole).
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]!;
    if (i !== lastRan && s.output && s.output.length > cap) s.output = s.output.slice(0, cap);
  }

  return {
    steps,
    output: current,
    outputIsText: currentIsText,
    failedAt,
    ms: Math.round(now() - started),
  };
}
