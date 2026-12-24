import { EditorView, ViewPlugin } from "@codemirror/view";

type Align = "none" | "left" | "center" | "right";

interface ParsedTable {
  from: number;
  to: number;
  rows: string[][];
  alignments: Align[];
  rowIndex: number;
  colIndex: number;
}

function splitCells(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed) return [];
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "\\" && trimmed[i + 1] === "|") {
      cur += "\\|";
      i++;
      continue;
    }
    if (ch === "|") {
      cells.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur);
  if (trimmed.startsWith("|")) cells.shift();
  if (trimmed.endsWith("|") && cells.length > 0 && cells[cells.length - 1].trim() === "") {
    cells.pop();
  }
  return cells.map((c) => c.trim());
}

function alignmentOf(cell: string): Align {
  const s = cell.trim();
  const l = s.startsWith(":");
  const r = s.endsWith(":");
  if (l && r) return "center";
  if (l) return "left";
  if (r) return "right";
  return "none";
}

function alignmentCell(a: Align): string {
  switch (a) {
    case "left":
      return ":---";
    case "center":
      return ":---:";
    case "right":
      return "---:";
    default:
      return "---";
  }
}

/// 直接从当前文档的行结构定位表格（不依赖异步解析模型，避免连续操作错位）。
function parseTableAt(view: EditorView): ParsedTable | null {
  const state = view.state;
  const doc = state.doc;
  const head = state.selection.main.head;
  const line = doc.lineAt(head);

  const isPipeLine = (n: number): boolean => {
    if (n < 1 || n > doc.lines) return false;
    const t = doc.line(n).text.trim();
    return t.startsWith("|") && t.endsWith("|") && t.length > 2;
  };

  if (!isPipeLine(line.number)) return null;

  let start = line.number;
  let end = line.number;
  while (isPipeLine(start - 1)) start--;
  while (isPipeLine(end + 1)) end++;
  if (end - start < 1) return null;

  const lines: string[] = [];
  for (let n = start; n <= end; n++) lines.push(doc.line(n).text);

  const rows = lines.map(splitCells);
  const colCount = Math.max(1, rows[0].length);
  for (const r of rows) {
    while (r.length < colCount) r.push("");
    r.length = colCount;
  }
  const alignments: Align[] = rows[1].map(alignmentOf);
  while (alignments.length < colCount) alignments.push("none");
  alignments.length = colCount;

  const rowIndex = Math.max(0, Math.min(rows.length - 1, line.number - start));

  const prefix = doc.sliceString(doc.line(line.number).from, head);
  let pipes = 0;
  let esc = false;
  for (const ch of prefix) {
    if (esc) {
      esc = false;
      continue;
    }
    if (ch === "\\") {
      esc = true;
      continue;
    }
    if (ch === "|") pipes++;
  }
  const leading = lines[rowIndex]?.trim().startsWith("|") ?? true;
  const colIndex = Math.max(0, Math.min(colCount - 1, leading ? pipes - 1 : pipes));

  return {
    from: doc.line(start).from,
    to: doc.line(end).to,
    rows,
    alignments,
    rowIndex,
    colIndex,
  };
}

function buildTableSource(rows: string[][], alignments: Align[]): string {
  const cols = alignments.length;
  const norm = rows.map((r) => {
    const cells = r.slice(0, cols);
    while (cells.length < cols) cells.push("");
    return "| " + cells.map((c) => c.trim()).join(" | ") + " |";
  });
  norm[1] = "| " + alignments.map(alignmentCell).join(" | ") + " |";
  return norm.join("\n");
}

class TableToolbarPlugin {
  private toolbar: HTMLDivElement;
  private table: ParsedTable | null = null;
  private scheduled = false;

  constructor(private view: EditorView) {
    this.toolbar = document.createElement("div");
    this.toolbar.className = "cm-md-table-toolbar";
    this.toolbar.hidden = true;
    document.body.appendChild(this.toolbar);
    this.buildButtons();
    this.scheduleSync();
  }

  destroy(): void {
    this.toolbar.remove();
  }

  update(u: { selectionSet: boolean; docChanged: boolean }): void {
    if (u.selectionSet || u.docChanged) this.scheduleSync();
  }

  private scheduleSync(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      if (!this.toolbar.isConnected) return;
      this.sync();
    });
  }

  private button(label: string, title: string, action: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.title = title;
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", (e) => {
      e.preventDefault();
      action();
      this.scheduleSync();
    });
    return b;
  }

  private sep(): HTMLSpanElement {
    const s = document.createElement("span");
    s.className = "cm-md-tt-sep";
    return s;
  }

  private buildButtons(): void {
    const mk = (label: string, title: string, op: (t: ParsedTable) => void) =>
      this.button(label, title, () => {
        // 每次点击都基于当前文档重新解析，绝不使用缓存的旧范围
        const t = parseTableAt(this.view);
        if (!t) return;
        op(t);
      });

    this.toolbar.appendChild(mk("↑ 行", "在上方插入行", (t) => this.insertRow(t, -1)));
    this.toolbar.appendChild(mk("↓ 行", "在下方插入行", (t) => this.insertRow(t, 1)));
    this.toolbar.appendChild(mk("删行", "删除当前行", (t) => this.deleteRow(t)));
    this.toolbar.appendChild(this.sep());
    this.toolbar.appendChild(mk("← 列", "在左侧插入列", (t) => this.insertCol(t, -1)));
    this.toolbar.appendChild(mk("→ 列", "在右侧插入列", (t) => this.insertCol(t, 1)));
    this.toolbar.appendChild(mk("删列", "删除当前列", (t) => this.deleteCol(t)));
    this.toolbar.appendChild(this.sep());
    this.toolbar.appendChild(mk("左", "当前列左对齐", (t) => this.setAlign(t, "left")));
    this.toolbar.appendChild(mk("中", "当前列居中", (t) => this.setAlign(t, "center")));
    this.toolbar.appendChild(mk("右", "当前列右对齐", (t) => this.setAlign(t, "right")));
  }

  private commit(t: ParsedTable): void {
    const text = buildTableSource(t.rows, t.alignments);
    const head = this.view.state.selection.main.head;
    this.view.dispatch({
      changes: { from: t.from, to: t.to, insert: text },
      selection: { anchor: Math.min(head, t.from + text.length) },
    });
  }

  private insertRow(t: ParsedTable, dir: -1 | 1): void {
    const at = t.rowIndex <= 1 ? 2 : t.rowIndex + (dir === 1 ? 1 : 0);
    const row = new Array(t.alignments.length).fill("");
    t.rows.splice(Math.max(2, Math.min(t.rows.length, at)), 0, row);
    this.commit(t);
  }

  private deleteRow(t: ParsedTable): void {
    if (t.rowIndex <= 1) return;
    if (t.rows.length <= 3) {
      t.rows[t.rowIndex] = new Array(t.alignments.length).fill("");
    } else {
      t.rows.splice(t.rowIndex, 1);
    }
    this.commit(t);
  }

  private insertCol(t: ParsedTable, dir: -1 | 1): void {
    const at = Math.max(0, Math.min(t.alignments.length, t.colIndex + (dir === 1 ? 1 : 0)));
    for (const r of t.rows) r.splice(at, 0, "");
    t.alignments.splice(at, 0, "none");
    this.commit(t);
  }

  private deleteCol(t: ParsedTable): void {
    if (t.alignments.length <= 1) return;
    const at = Math.max(0, Math.min(t.alignments.length - 1, t.colIndex));
    for (const r of t.rows) r.splice(at, 1);
    t.alignments.splice(at, 1);
    this.commit(t);
  }

  private setAlign(t: ParsedTable, a: Align): void {
    t.alignments[t.colIndex] = a;
    this.commit(t);
  }

  private sync(): void {
    try {
      const t = parseTableAt(this.view);
      this.table = t;
      if (!t) {
        this.toolbar.hidden = true;
        return;
      }
      this.toolbar.hidden = false;
      const coords = this.view.coordsAtPos(t.from);
      if (coords) {
        const rect = this.toolbar.getBoundingClientRect();
        const width = rect.width || 320;
        const left = Math.max(8, Math.min(coords.left, window.innerWidth - width - 8));
        const top = Math.max(8, coords.top - (rect.height || 34) - 6);
        this.toolbar.style.left = `${left}px`;
        this.toolbar.style.top = `${top}px`;
      }
    } catch (err) {
      console.error("[tableToolbar] sync failed", err);
      this.toolbar.hidden = true;
    }
  }
}

export const tableToolbarExtension = ViewPlugin.fromClass(TableToolbarPlugin);
