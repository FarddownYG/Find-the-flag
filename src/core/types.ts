/**
 * Core contracts. A tool is a pure function: (input, options) -> outputs.
 * The shell builds every widget from these declarations, so a tool never touches the DOM.
 */
import type { AnalysisResult } from './analyze';

export type Category = 'encoding' | 'crypto' | 'stego' | 'forensics' | 'audio' | 'misc';

export const CATEGORIES: { id: Category; name: string; blurb: string }[] = [
  { id: 'encoding', name: 'Encoding', blurb: 'Bases, charcodes, URL, morse, auto-decode' },
  { id: 'crypto', name: 'Crypto', blurb: 'Classical ciphers, XOR, hashes, JWT' },
  { id: 'stego', name: 'Steganography', blurb: 'Pixels, bit planes, metadata, hidden text' },
  { id: 'forensics', name: 'Forensics', blurb: 'Hexdump, magic bytes, carving, archives' },
  { id: 'audio', name: 'Audio', blurb: 'Spectrogram, tones' },
  { id: 'misc', name: 'Misc', blurb: 'Converters and text utilities' },
];

/** RGBA, 8 bits per channel, row-major. Same shape as DOM ImageData but usable in Node/workers. */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface FileInput {
  /** Raw bytes as provided (file or pasted text, UTF-8 / hex / base64 per the input bar). */
  bytes: Uint8Array;
  name?: string;
}

export interface ImageInput extends FileInput {
  /** Exact pixels (PNG/BMP decoded in pure JS; other formats via the browser decoder). */
  image: RgbaImage;
}

export interface AudioInput extends FileInput {
  sampleRate: number;
  /** One Float32Array per channel, samples in [-1, 1]. */
  channels: Float32Array[];
}

/**
 * A file read on demand: nothing is loaded up front, so multi-gigabyte disk images stay usable.
 * The worker receives only the Blob handle; read() slices it.
 */
export interface LazyFile {
  name?: string;
  size: number;
  blob: Blob;
  /** Bytes [offset, offset + length), clamped to the file. */
  read(offset: number, length: number): Promise<Uint8Array>;
}

export type InputKind = 'text' | 'bytes' | 'image' | 'audio' | 'file';

export type InputValue<K extends InputKind> = K extends 'text'
  ? string
  : K extends 'bytes'
    ? FileInput
    : K extends 'image'
      ? ImageInput
      : K extends 'audio'
        ? AudioInput
        : K extends 'file'
          ? LazyFile
          : never;

// ---------- options ----------

interface OptionBase<T> {
  label: string;
  default: T;
  hint?: string;
  /** Hide the control unless this returns true for the current values. */
  showIf?: (values: Record<string, unknown>) => boolean;
}

export interface SelectOption<T extends string = string> extends OptionBase<T> {
  type: 'select';
  choices: readonly { value: T; label: string }[];
  /** Render as a segmented toggle (good for 2-4 choices such as encode/decode). */
  segmented?: boolean;
}
export interface TextOption extends OptionBase<string> {
  type: 'text';
  placeholder?: string;
}
export interface NumberOption extends OptionBase<number> {
  type: 'number';
  min?: number;
  max?: number;
  step?: number;
}
export interface BoolOption extends OptionBase<boolean> {
  type: 'bool';
}

/**
 * A streamed file option (a wordlist): the page passes the File handle, nothing is read into
 * memory, so a multi-gigabyte list is fine. The tool reads it line by line with core/wordlist.ts.
 * `gz` marks a gzip-compressed list (decompressed in the stream).
 */
export interface WordlistFile {
  blob: Blob;
  name: string;
  size: number;
  gz: boolean;
}

/** A second file next to the main input (e.g. the other image to XOR with). Null until chosen. */
export interface FileOption<
  K extends 'bytes' | 'image' | 'blob' = 'bytes' | 'image' | 'blob',
> extends OptionBase<null> {
  type: 'file';
  kind: K;
}

export type OptionSpec = SelectOption | TextOption | NumberOption | BoolOption | FileOption;
export type OptionSpecs = Record<string, OptionSpec>;

export type OptionValues<O> = {
  [K in keyof O]: O[K] extends SelectOption<infer T>
    ? T
    : O[K] extends NumberOption
      ? number
      : O[K] extends BoolOption
        ? boolean
        : O[K] extends FileOption<'image'>
          ? ImageInput | null
          : O[K] extends FileOption<'bytes'>
            ? FileInput | null
            : O[K] extends FileOption<'blob'>
              ? WordlistFile | null
              : string;
};

/** Example option values: file options take a sample name instead of loaded data. */
export type ExampleOptions<V> = {
  [K in keyof V]?: V[K] extends FileInput | null ? { sample: string } : V[K];
};

// ---------- outputs ----------

export type Output =
  | { type: 'text'; label?: string; value: string }
  | { type: 'bytes'; label?: string; value: Uint8Array; filename?: string }
  | {
      type: 'table';
      label?: string;
      columns: string[];
      rows: (string | number)[][];
      /** Row index -> true: emphasise that row (e.g. best candidate). */
      highlight?: number[];
    }
  | { type: 'kv'; label?: string; entries: [string, string][] }
  | { type: 'image'; label?: string; image: RgbaImage; filename?: string }
  | {
      type: 'files';
      label?: string;
      /** For large results pass `blob` (and an empty `data`): it is downloaded as-is. */
      files: { name: string; data: Uint8Array; blob?: Blob; note?: string }[];
    }
  /** An encoded image shown as-is (JPEG thumbnail, embedded PNG...), with download and "Send to". */
  | { type: 'picture'; label?: string; data: Uint8Array; mime: string; filename?: string }
  /**
   * Sound to listen to (a WAV the tool produced): native player, download, "Send to" an audio
   * tool. A Uint8Array leaves the worker as a Blob (one copy in the worker, none on the page),
   * so the tool must not reuse that array after returning it.
   */
  | {
      type: 'audio';
      label?: string;
      data: Uint8Array | Blob;
      /** Default 'audio/wav'. */
      mime?: string;
      filename?: string;
    }
  /**
   * A location. Coordinates and map links render with no network access; the interactive map
   * only loads OpenStreetMap tiles after the user clicks "Show map".
   */
  | {
      type: 'map';
      label?: string;
      lat: number;
      lon: number;
      zoom?: number;
      /** 'zero' = 0, 0 (an empty fix); 'range' = off the globe. Set when the position is doubtful. */
      problem?: 'zero' | 'range';
      /** Already formatted, e.g. "33 m". */
      altitude?: string;
      /** Already formatted GPS date/time. */
      time?: string;
    }
  /**
   * Buttons that set option values and re-run the tool ("Apply this order", "Use height 480").
   * This is how a tool proposes a fix the user can accept in one click. With `open`, the button
   * opens another tool instead: `text` becomes its input and `options` its option values
   * ("Open in Playfair" from the cipher identifier).
   */
  | {
      type: 'actions';
      label?: string;
      actions: {
        label: string;
        options: Record<string, unknown>;
        primary?: boolean;
        open?: { tool: string; text: string };
      }[];
    }
  /**
   * A list the user reorders (drag, or the ↑/↓ buttons). Every change writes the item ids,
   * space-separated, into the text option `option` and re-runs the tool.
   */
  | {
      type: 'reorder';
      label?: string;
      option: string;
      items: { id: string; label: string; detail?: string }[];
    }
  /**
   * Runs an HTML/JS payload in an isolated iframe (public/xss-sandbox.html) so the user can see
   * whether it executes, while a null origin and the frame's own strict CSP guarantee it reads no
   * real cookie and reaches no network. Only the XSS workshop emits this; the page builds the
   * iframe and nothing runs until the user clicks. See src/ui/xss-sandbox.ts.
   */
  | { type: 'sandbox'; label?: string; payload: string }
  /**
   * The verdict of the analysis pipeline (src/core/analyze.ts): findings by confidence, what was
   * checked. Only the hidden `analyze` tool emits it; the home page draws it as a layered report
   * (src/ui/analysis-view.ts), explanation first.
   */
  | { type: 'analysis'; label?: string; result: AnalysisResult }
  /**
   * Many pictures of one input, grouped (bit planes, colour remaps, filters...). The page draws
   * a lazy thumbnail grid with a full-screen viewer (zoom, pan, pixel inspector, PNG downloads);
   * `lookFirst` lists the ids of the items worth opening first. Keep the total pixel count
   * bounded: the images cross the worker boundary by structured clone.
   */
  | {
      type: 'gallery';
      label?: string;
      groups: { title: string; items: GalleryItem[] }[];
      lookFirst?: string[];
    }
  | { type: 'note'; level: 'info' | 'warn' | 'error' | 'success'; text: string };

/** One picture of a gallery. `id` is unique across the whole gallery. */
export interface GalleryItem {
  id: string;
  label: string;
  image: RgbaImage;
  /** Shown under the picture in the viewer (why it is here, what to look for). */
  note?: string;
  /** The tool's triage found this one worth a look. */
  suspect?: boolean;
}

export type ToolResult = Output[];

/** What the home "triage" box hands to each tool's detect(). */
export interface Sample {
  text: string | null;
  bytes: Uint8Array;
  name?: string;
}

export interface Detection<O = Record<string, unknown>> {
  /** 0..1 — how confident the tool is that it is the right one for this sample. */
  score: number;
  /** Options to preselect when the user opens the tool from triage. */
  options?: Partial<O>;
  reason?: string;
}

export type ExampleInput = string | { sample: string } | { hex: string };

// ---------- symbol keyboard ----------

/**
 * One stroke or filled shape of a drawn symbol, as an SVG path in the symbol's own box. The ink
 * is the page's text colour on screen and a fixed dark colour in a downloaded picture.
 */
export interface GlyphShape {
  /** SVG path data. */
  d: string;
  /** A colour, 'ink' for the ink colour; omitted = not filled. */
  fill?: string;
  /** A colour, 'ink' for the ink colour (the default), 'none' for no outline. */
  stroke?: string;
  /** Outline width in the symbol's units (default 3). */
  width?: number;
  /** 0..1 (default 1). */
  opacity?: number;
}

/** A symbol drawn in a w x h box. */
export interface Glyph {
  w: number;
  h: number;
  shapes: GlyphShape[];
}

/**
 * A key of an on-screen keyboard shown next to the text input: pressing it appends `text` to the
 * input (the Space and Backspace keys come with the keyboard). `label` is what a screen reader
 * says, so a key reads as its letter.
 */
export interface KeypadKey {
  text: string;
  label: string;
  glyph: Glyph;
}

export interface Example<O> {
  label: string;
  input: ExampleInput;
  options?: ExampleOptions<O>;
  /** Substring that must appear in the rendered output. Used by the unit + browser test suites. */
  expect: string;
}

export interface ToolDef<K extends InputKind = InputKind, O extends OptionSpecs = OptionSpecs> {
  /** Unique, kebab-case, stable: it is the URL (#/tool/<id>). */
  id: string;
  name: string;
  category: Category;
  /** One line, shown under the title and in search results. */
  description: string;
  /**
   * Runs like any tool (worker, cancel) but is not listed: not in the catalog, the search, the
   * triage ranking or the generated tool list. The home page's analysis is one.
   */
  hidden?: boolean;
  /** Extra search keywords (aliases, tool names people know: "zsteg", "binwalk"...). */
  tags?: string[];
  input: K;
  /** Placeholder for the input box — show the expected format. */
  placeholder?: string;
  options?: O;
  /** Re-run on every keystroke/option change. Default: true for text, false otherwise. */
  live?: boolean;
  /**
   * Text tools only: true when these options give a result with an empty input box (a generator, a
   * cheatsheet). Otherwise the page waits for input and shows nothing. Runs on the page.
   */
  runsEmpty?: (options: OptionValues<O>) => boolean;
  examples: Example<OptionValues<O>>[];
  detect?: (sample: Sample) => Detection<OptionValues<O>> | null;
  /**
   * Text tools only: an on-screen keyboard of drawn symbols under the input box (decode a picture
   * alphabet by clicking what you see). Runs on the page, so keep it cheap; it is asked again
   * whenever an option changes.
   */
  keypad?: (options: OptionValues<O>) => KeypadKey[];
  run: (input: InputValue<K>, options: OptionValues<O>) => ToolResult | Promise<ToolResult>;
}

/** Erased form used by the registry and the shell. */
export type AnyTool = ToolDef<InputKind, OptionSpecs>;
