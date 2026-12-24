// 表格源码生成/定位的纯函数：供 livePreview 的表格 widget 与 node:test 复用。
// 保持无 DOM / 无 CodeMirror 依赖，便于在 Node 里直接单测。

export interface TableRangeLike {
  index: number;
  from: number;
  to: number;
}

/**
 * 整表删除的源码范围：末尾换行保留给后文（避免和下一段粘连），
 * 位置夹在文档长度内。
 */
export function tableDeleteRange(
  docText: string,
  from: number,
  to: number,
): { from: number; to: number } {
  const start = Math.max(0, Math.min(from, docText.length));
  let end = Math.max(start, Math.min(to, docText.length));
  if (end > start && docText[end - 1] === "\n") {
    end -= 1;
    if (end > start && docText[end - 1] === "\r") end -= 1;
  }
  return { from: start, to: end };
}

/** 引用块内（"> " 开头）的表格：解析没问题，但回写会丢掉引用前缀，应回退为普通文本编辑。 */
export function isQuotedTableLine(line: string): boolean {
  return /^\s{0,3}>/.test(line);
}

/**
 * 表格是否带行前缀（列表标记 / 引用 ">" / 缩进）。
 * 回写目前不做前缀保真，这类表格一律回退普通文本编辑，避免首次编辑就把结构改坏。
 */
export function hasTablePrefix(
  blockFrom: number,
  firstLineFrom: number,
  lineTexts: readonly string[],
): boolean {
  if (blockFrom > firstLineFrom) return true; // 表格起点前已有列表标记/缩进/引用
  return lineTexts.some((t) => /^[\s>]/.test(t));
}

/** 按未转义竖线切分一行表格（保留单元格内的 Markdown 标记原文）。 */
export function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && s[i + 1] === "|") {
      cur += "|";
      i++;
      continue;
    }
    if (ch === "|") {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

export interface ParsedTableSource {
  header: string[];
  rows: string[][];
}

/**
 * 从表格源码区间提取单元格原文（保留 ** / 链接等标记）。
 * cols 为对齐行给出的列数：任何一行比 cols 宽（额外列会被截断）、
 * 或对齐行单元格数与 cols 不一致时返回 null，调用方应回退源码编辑、禁止回写。
 */
export function parseTableSource(source: string, cols: number): ParsedTableSource | null {
  if (cols < 1) return null;
  const lines = source.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length < 2) return null;
  const header = splitTableRow(lines[0]);
  if (header.length === 0 || header.length > cols) return null;
  const delimiter = splitTableRow(lines[1]);
  if (delimiter.length !== cols) return null;
  const rows: string[][] = [];
  for (const line of lines.slice(2)) {
    const cells = splitTableRow(line);
    if (cells.length > cols) return null; // 超宽行：回写会丢列，宁可回退源码
    rows.push(cells);
  }
  return { header, rows };
}

/** 单元格转义：只转义未转义的竖线，换行压成空格。 */
export function escapeTableCell(s: string): string {
  return s.replace(/(?<!\\)\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

export function alignmentMarker(a: string): string {
  return a === "center" ? ":---:" : a === "left" ? ":---" : a === "right" ? "---:" : "---";
}


export interface TableSize {
  cols: number;
  rows: number;
}

/** 插入表格的尺寸范围：列 1–10、行 2–30（含表头）。 */
export function clampTableSize(cols: number, rows: number): TableSize {
  const c = Number.isFinite(cols) ? Math.round(cols) : 2;
  const r = Number.isFinite(rows) ? Math.round(rows) : 2;
  return {
    cols: Math.min(10, Math.max(1, c)),
    rows: Math.min(30, Math.max(2, r)),
  };
}

/**
 * 按列数/行数（含表头）生成要插入的 Markdown 表格源码。
 * headerName 由调用方按当前语言提供；缺省用英文 "Column N"（纯函数默认不依赖 i18n）。
 */
export function buildTableSnippet(
  cols: number,
  rows: number,
  headerName?: (index: number) => string,
): string {
  const size = clampTableSize(cols, rows);
  const header = Array.from(
    { length: size.cols },
    (_, i) => (headerName ? headerName(i) : `Column ${i + 1}`),
  );
  const rowLine = (cells: string[]) => "| " + cells.join(" | ") + " |";
  const lines = [rowLine(header), rowLine(new Array(size.cols).fill("---"))];
  for (let r = 1; r < size.rows; r++) lines.push(rowLine(new Array(size.cols).fill("")));
  return lines.join("\n");
}

/**
 * 生成 GFM 表格源码。rows[0] 是表头；每行按 alignments 长度补齐/截断。
 * 输出统一带首尾竖线：对无外框竖线的合法 GFM 表格也能安全写回。
 */
export function buildTableSource(rows: string[][], alignments: string[]): string {
  const cols = Math.max(1, alignments.length);
  const cell = (row: string[], i: number) => escapeTableCell(row[i] ?? "");
  const rowLine = (row: string[]) =>
    "| " + Array.from({ length: cols }, (_, i) => cell(row, i)).join(" | ") + " |";
  const lines = [rowLine(rows[0] ?? [])];
  lines.push(
    "| " +
      Array.from({ length: cols }, (_, i) => alignmentMarker(alignments[i] ?? "none")).join(" | ") +
      " |",
  );
  for (const row of rows.slice(1)) lines.push(rowLine(row));
  return lines.join("\n");
}

/**
 * 回写目标区间：优先用 posAtDOM 的当前位置命中 TableModel（不依赖 tableIndex，
 * 表格行数变化后仍然准确），其次按 tableIndex 兜底；位置一律夹到文档范围内。
 */
export function pickTableRange(
  tables: readonly TableRangeLike[],
  pos: number | null,
  index: number,
  docLength: number,
): { from: number; to: number } | null {
  const clamp = (t: TableRangeLike) => {
    const from = Math.max(0, Math.min(t.from, docLength));
    const to = Math.max(from, Math.min(t.to, docLength));
    return { from, to };
  };
  if (pos != null) {
    const hit = tables.find((t) => t.from <= pos && pos <= t.to);
    if (hit) return clamp(hit);
  }
  const byIndex = tables.find((t) => t.index === index);
  return byIndex ? clamp(byIndex) : null;
}
