// 与 crates/md-core/src/model.rs 的 serde camelCase 输出一一对应。
// 所有位置均为 UTF-16 code unit（CodeMirror doc 索引）。

export interface Range {
  from: number;
  to: number;
}

export type BlockKind =
  | "paragraph"
  | "heading"
  | "blockquote"
  | "listItem"
  | "codeBlock"
  | "table"
  | "mathBlock"
  | "mermaid"
  | "hr"
  | "htmlBlock"
  | "footnoteDef";

export interface BlockSpan {
  kind: BlockKind;
  from: number;
  to: number;
  lineFrom: number;
  lineTo: number;
  markerRanges: Range[];
  contentFrom: number | null;
  contentTo: number | null;
  headingLevel: number | null;
  codeLang: string | null;
  tableIndex: number | null;
  mathIndex: number | null;
  listOrdered: boolean | null;
  taskChecked: boolean | null;
}

export type InlineKind =
  | "em"
  | "strong"
  | "strike"
  | "code"
  | "link"
  | "image"
  | "inlineMath"
  | "footnoteRef";

export interface InlineSpan {
  kind: InlineKind;
  from: number;
  to: number;
  contentFrom: number;
  contentTo: number;
  markerRanges: Range[];
  blockIndex: number;
  url: string | null;
  title: string | null;
  alt: string | null;
  tex: string | null;
}

export interface Heading {
  level: number;
  text: string;
  from: number;
  line: number;
}

export interface Stats {
  chars: number;
  charsNoSpaces: number;
  latinWords: number;
  cjkChars: number;
  words: number;
  paragraphs: number;
  readingMinutes: number;
}

export interface TableModel {
  index: number;
  alignments: string[];
  header: string[];
  rows: string[][];
  from: number;
  to: number;
}

export interface MathBlock {
  index: number;
  tex: string;
  from: number;
  to: number;
}

export interface ImageRef {
  from: number;
  to: number;
  src: string;
  alt: string;
  title: string;
}

export interface DocModel {
  revision: number;
  blocks: BlockSpan[];
  inlines: InlineSpan[];
  outline: Heading[];
  stats: Stats;
  tables: TableModel[];
  mathBlocks: MathBlock[];
  images: ImageRef[];
}

export interface ParseOptions {
  tables: boolean;
  math: boolean;
  footnotes: boolean;
  taskLists: boolean;
  strikethrough: boolean;
  headingIds: boolean;
}

export const DEFAULT_PARSE_OPTIONS: ParseOptions = {
  tables: true,
  math: true,
  footnotes: true,
  taskLists: true,
  strikethrough: true,
  headingIds: true,
};

export const EMPTY_MODEL: DocModel = {
  revision: 0,
  blocks: [],
  inlines: [],
  outline: [],
  stats: {
    chars: 0,
    charsNoSpaces: 0,
    latinWords: 0,
    cjkChars: 0,
    words: 0,
    paragraphs: 0,
    readingMinutes: 0,
  },
  tables: [],
  mathBlocks: [],
  images: [],
};
