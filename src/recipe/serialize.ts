/**
 * Recipes as text: a JSON document (export / import) and a compact URL fragment
 * (#/recipe/<deflate + base64url of the same JSON>). Everything read back is untrusted: it is
 * checked field by field and rebuilt as new plain objects; anything malformed is refused with a
 * reason. A recipe carries its custom operations (code included), which the page will not run
 * until the user has approved them.
 */
import { deflateSync } from 'fflate';
import { fromBase64, toBase64, utf8Decode, utf8Encode } from '../lib/bytes';
import { inflateCapped } from '../tools/encoding/_inflate';
import { checkCustomOp, CUSTOM_LIMITS } from './custom';
import type { CustomOpDef, CustomParam, ParamValues, Recipe, RecipeStep } from './types';

export const RECIPE_FORMAT = 'ftf-recipe';
export const RECIPE_VERSION = 1;

export const LIMITS = {
  steps: 100,
  custom: 20,
  params: 24,
  value: 10_000,
  /** Input bytes carried in a shared URL (larger inputs are left out). */
  urlInput: 32_768,
  /** Inflated size of a URL payload. */
  urlPayload: 1_048_576,
} as const;

export interface RecipeDocument {
  format: typeof RECIPE_FORMAT;
  version: typeof RECIPE_VERSION;
  steps: RecipeStep[];
  custom: CustomOpDef[];
  /** Base64 of the input (URL fragments only, when small enough). */
  input?: string;
}

export class RecipeFormatError extends Error {
  override name = 'RecipeFormatError';
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const fail = (why: string): never => {
  throw new RecipeFormatError(why);
};

function readParams(v: unknown, where: string): ParamValues {
  if (v === undefined) return {};
  if (!isRecord(v)) return fail(`${where}: params must be an object`);
  const keys = Object.keys(v);
  if (keys.length > LIMITS.params) fail(`${where}: too many params`);
  const out: ParamValues = {};
  for (const k of keys) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(k))
      fail(`${where}: bad param name "${k.slice(0, 40)}"`);
    const x = v[k];
    if (typeof x === 'string') {
      if (x.length > LIMITS.value) fail(`${where}: param "${k}" is too long`);
      out[k] = x;
    } else if (typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x))) out[k] = x;
    else fail(`${where}: param "${k}" must be a string, number or boolean`);
  }
  return out;
}

function readStep(v: unknown, i: number): RecipeStep {
  const where = `step ${i + 1}`;
  if (!isRecord(v)) return fail(`${where}: not an object`);
  const op = v['op'];
  if (typeof op !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(op) || op.length > 64)
    fail(`${where}: bad operation id`);
  const step: RecipeStep = { op: op as string, params: readParams(v['params'], where) };
  if (v['disabled'] === true) step.disabled = true;
  return step;
}

const str = (v: unknown, max: number, what: string): string => {
  if (typeof v !== 'string') return fail(`${what} must be a string`);
  if (v.length > max) fail(`${what} is too long`);
  return v;
};

function readCustom(v: unknown, i: number): CustomOpDef {
  const where = `custom operation ${i + 1}`;
  if (!isRecord(v)) return fail(`${where}: not an object`);
  const rawParams = v['params'] ?? [];
  if (!Array.isArray(rawParams) || rawParams.length > CUSTOM_LIMITS.params)
    fail(`${where}: params must be a list of at most ${CUSTOM_LIMITS.params}`);
  const params: CustomParam[] = (rawParams as unknown[]).map((p, j) => {
    const pw = `${where}, parameter ${j + 1}`;
    if (!isRecord(p)) return fail(`${pw}: not an object`);
    const type = p['type'];
    if (type !== 'text' && type !== 'number' && type !== 'bool' && type !== 'select')
      fail(`${pw}: bad type`);
    const out: CustomParam = {
      key: str(p['key'], CUSTOM_LIMITS.key, `${pw} key`),
      type: type as CustomParam['type'],
      default: str(p['default'] ?? '', CUSTOM_LIMITS.value, `${pw} default`),
    };
    if (p['choices'] !== undefined) {
      const c = p['choices'];
      if (!Array.isArray(c) || c.length > CUSTOM_LIMITS.choices) fail(`${pw}: bad choices`);
      out.choices = (c as unknown[]).map((x) => str(x, 200, `${pw} choice`));
    }
    return out;
  });
  const def: CustomOpDef = {
    id: str(v['id'], 48, `${where} id`),
    name: str(v['name'], CUSTOM_LIMITS.name, `${where} name`),
    group: str(v['group'] ?? '', CUSTOM_LIMITS.group, `${where} group`),
    params,
    code: str(v['code'], CUSTOM_LIMITS.code, `${where} code`),
  };
  const problems = checkCustomOp(def);
  if (problems.length) fail(`${where}: ${problems.join('; ')}`);
  return def;
}

/** Check a parsed JSON value and rebuild it as a recipe (plus the input, when it carries one). */
export function readRecipeDocument(v: unknown): { recipe: Recipe; input: Uint8Array | null } {
  if (!isRecord(v)) return fail('not a recipe (expected a JSON object)');
  if (v['format'] !== RECIPE_FORMAT) fail(`not a recipe (format must be "${RECIPE_FORMAT}")`);
  if (v['version'] !== RECIPE_VERSION) fail(`unsupported recipe version ${String(v['version'])}`);
  const steps = v['steps'];
  if (!Array.isArray(steps) || steps.length > LIMITS.steps)
    fail(`steps must be a list of at most ${LIMITS.steps}`);
  const custom = v['custom'] ?? [];
  if (!Array.isArray(custom) || custom.length > LIMITS.custom)
    fail(`custom must be a list of at most ${LIMITS.custom}`);
  const defs = (custom as unknown[]).map(readCustom);
  if (new Set(defs.map((d) => d.id)).size !== defs.length)
    fail('two custom operations share an id');
  let input: Uint8Array | null = null;
  if (v['input'] !== undefined) {
    try {
      input = fromBase64(str(v['input'], LIMITS.urlInput * 2, 'input'));
    } catch {
      fail('input is not valid Base64');
    }
  }
  return { recipe: { steps: (steps as unknown[]).map(readStep), custom: defs }, input };
}

export function toDocument(recipe: Recipe, input?: Uint8Array): RecipeDocument {
  // Only the custom operations the steps use travel with the recipe.
  const used = new Set(recipe.steps.map((s) => s.op));
  const doc: RecipeDocument = {
    format: RECIPE_FORMAT,
    version: RECIPE_VERSION,
    steps: recipe.steps.map((s) => ({
      op: s.op,
      params: { ...s.params },
      ...(s.disabled ? { disabled: true } : {}),
    })),
    custom: recipe.custom.filter((c) => used.has(c.id)),
  };
  if (input && input.length <= LIMITS.urlInput) doc.input = toBase64(input);
  return doc;
}

export const exportJson = (recipe: Recipe): string => JSON.stringify(toDocument(recipe), null, 2);

export function importJson(json: string): Recipe {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    return fail(`not valid JSON (${e instanceof Error ? e.message : String(e)})`);
  }
  return readRecipeDocument(parsed).recipe;
}

const B64_URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** The URL fragment payload: raw DEFLATE of the JSON document, Base64url without padding. */
export function encodeUrlPayload(recipe: Recipe, input?: Uint8Array): string {
  const json = JSON.stringify(toDocument(recipe, input));
  return toBase64(deflateSync(utf8Encode(json), { level: 9 }), B64_URL, false);
}

export function decodeUrlPayload(payload: string): { recipe: Recipe; input: Uint8Array | null } {
  if (!/^[A-Za-z0-9_-]+$/.test(payload)) fail('the link is damaged (unexpected characters)');
  let packed: Uint8Array;
  try {
    packed = fromBase64(payload);
  } catch {
    return fail('the link is damaged (bad Base64)');
  }
  const raw = inflateCapped(packed, 'raw', LIMITS.urlPayload);
  if (!raw) return fail('the link is damaged (cannot decompress it)');
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Decode(raw));
  } catch {
    return fail('the link is damaged (not JSON)');
  }
  return readRecipeDocument(parsed);
}
