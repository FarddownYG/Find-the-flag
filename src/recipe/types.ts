/**
 * Contracts of the recipe workshop. An operation is a pure step: bytes in, bytes (or text) out,
 * with declared, typed parameters. Operations adapt FTF's existing primitives (see ops.ts); they
 * never re-implement them.
 */

export type OpCategory = 'encoding' | 'crypto' | 'compression' | 'text' | 'data' | 'custom';

export const OP_CATEGORIES: readonly OpCategory[] = [
  'encoding',
  'crypto',
  'compression',
  'text',
  'data',
  'custom',
];

interface ParamBase<T> {
  label: string;
  default: T;
}
export interface TextParam extends ParamBase<string> {
  type: 'text';
}
export interface NumberParam extends ParamBase<number> {
  type: 'number';
  min?: number;
  max?: number;
}
export interface BoolParam extends ParamBase<boolean> {
  type: 'bool';
}
export interface SelectParam<T extends string = string> extends ParamBase<T> {
  type: 'select';
  choices: readonly T[];
}

export type ParamSpec = TextParam | NumberParam | BoolParam | SelectParam;
export type ParamSpecs = Record<string, ParamSpec>;
export type ParamValue = string | number | boolean;
export type ParamValues = Record<string, ParamValue>;

export type ValuesOf<P extends ParamSpecs> = {
  [K in keyof P]: P[K] extends SelectParam<infer T>
    ? T
    : P[K] extends NumberParam
      ? number
      : P[K] extends BoolParam
        ? boolean
        : string;
};

/** What an operation returns: bytes, or text (stored as its UTF-8 bytes). */
export type OpOutput = Uint8Array | string;

export interface OpDef<P extends ParamSpecs = ParamSpecs> {
  /** Stable, kebab-case: it is written in shared recipes. */
  id: string;
  name: string;
  category: OpCategory;
  description: string;
  params: P;
  run(input: Uint8Array, params: ValuesOf<P>): OpOutput | Promise<OpOutput>;
}

/** Erased form used by the registry and the engine. */
export interface AnyOp {
  id: string;
  name: string;
  category: OpCategory;
  description: string;
  params: ParamSpecs;
  /** Set on operations the user wrote (their code runs in the sandbox). */
  custom?: true;
  run(input: Uint8Array, params: ParamValues): OpOutput | Promise<OpOutput>;
}

export function defineOp<const P extends ParamSpecs>(def: OpDef<P>): AnyOp {
  return def as unknown as AnyOp;
}

// ---------- custom operations ----------

export type CustomParamType = 'text' | 'number' | 'bool' | 'select';

export interface CustomParam {
  /** Identifier the code reads: params.<key>. */
  key: string;
  type: CustomParamType;
  /** Default value, as typed ('true'/'false' for bool, choices comma-separated for select). */
  default: string;
  /** select only: the choices. */
  choices?: string[];
}

/** A user-written operation: a JS function body run in the sandbox. */
export interface CustomOpDef {
  /** "custom-<slug>". */
  id: string;
  name: string;
  /** Free label shown in the list (the operation is always under "custom"). */
  group: string;
  params: CustomParam[];
  /** Body of function (input, text, params): returns a string or bytes. */
  code: string;
}

// ---------- recipes ----------

export interface RecipeStep {
  op: string;
  params: ParamValues;
  /** Skipped: its input passes through untouched. */
  disabled?: boolean;
}

export interface Recipe {
  steps: RecipeStep[];
  /** The custom operations the steps use, carried with the recipe so it can be shared. */
  custom: CustomOpDef[];
}

export type StepStatus = 'ok' | 'error' | 'disabled' | 'skipped';

export interface StepResult {
  status: StepStatus;
  /** Output of the step (ok), or what it received (disabled: passes through). */
  output: Uint8Array | null;
  /** Byte length of the full output when `output` was cut for display. */
  length: number;
  /** The output is text (the op returned a string) rather than raw bytes. */
  text: boolean;
  error: string;
  ms: number;
}

export interface BakeResult {
  steps: StepResult[];
  /** The recipe's output: that of the last step that ran (the input if none did). */
  output: Uint8Array;
  outputIsText: boolean;
  /** Index of the first failing step, -1 if none. */
  failedAt: number;
  ms: number;
}
