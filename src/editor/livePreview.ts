import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import {
  Annotation,
  StateEffect,
  StateField,
  type ChangeDesc,
  type EditorState,
  type Range,
} from "@codemirror/state";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { BlockSpan, DocModel, InlineSpan, Range as SpanRange, TableModel } from "../wasm/types";
import { EMPTY_MODEL } from "../wasm/types";
import { parseMarkdown } from "../wasm/loader";
import { getLang, t as tr } from "../i18n";
import { fontStackFor } from "../fonts";
import {
  buildTableSource,
  hasTablePrefix,
  parseTableSource,
  pickTableRange,
  tableDeleteRange,
} from "./tableSource";
import { tableInsertPoint } from "./blockInsert";
import { redo as cmRedo, setBlockInsertHooks, undo as cmUndo } from "./commands";
import {
  canDeleteCol,
  canDeleteRow,
  cellSelectionCovers,
  tableOpsAvailability,
} from "./tableOps";
import { showContextMenu } from "../ui/contextMenu";
import { decodePathComponent, resolveImageFilePath } from "../paths";
import { isMac } from "../shortcuts";

// ─────────────────────────── 状态 ───────────────────────────

export const setDocModel = StateEffect.define<DocModel>();
export const refreshPreview = StateEffect.define<null>();

/// 标记「表格内部编辑」的变更：块装饰只做位置映射，不重建，避免输入时表格 DOM 被重置。
export const selfTableEdit = Annotation.define<boolean>();

export const docVersionField = StateField.define<number>({
  create: () => 0,
  update(v, tr) {
    return tr.docChanged ? v + 1 : v;
  },
});

function mapRange(r: SpanRange, ch: ChangeDesc): SpanRange {
  return { from: ch.mapPos(r.from, -1), to: ch.mapPos(r.to, 1) };
}

export function mapModel(m: DocModel, ch: ChangeDesc): DocModel {
  return {
    ...m,
    blocks: m.blocks.map((b) => ({
      ...b,
      from: ch.mapPos(b.from, -1),
      to: ch.mapPos(b.to, 1),
      markerRanges: b.markerRanges.map((r) => mapRange(r, ch)),
      contentFrom: b.contentFrom == null ? null : ch.mapPos(b.contentFrom, -1),
      contentTo: b.contentTo == null ? null : ch.mapPos(b.contentTo, 1),
    })),
    inlines: m.inlines.map((i) => ({
      ...i,
      from: ch.mapPos(i.from, -1),
      to: ch.mapPos(i.to, 1),
      contentFrom: ch.mapPos(i.contentFrom, -1),
      contentTo: ch.mapPos(i.contentTo, 1),
      markerRanges: i.markerRanges.map((r) => mapRange(r, ch)),
    })),
    outline: m.outline.map((h) => ({ ...h, from: ch.mapPos(h.from, -1) })),
    tables: m.tables.map((t) => ({
      ...t,
      from: ch.mapPos(t.from, -1),
      to: ch.mapPos(t.to, 1),
    })),
    mathBlocks: m.mathBlocks.map((t) => ({
      ...t,
      from: ch.mapPos(t.from, -1),
      to: ch.mapPos(t.to, 1),
    })),
    images: m.images.map((t) => ({
      ...t,
      from: ch.mapPos(t.from, -1),
      to: ch.mapPos(t.to, 1),
    })),
  };
}

export const docModelField = StateField.define<DocModel>({
  create: () => EMPTY_MODEL,
  update(value, tr) {
    let next = value;
    for (const e of tr.effects) if (e.is(setDocModel)) next = e.value;
    if (tr.docChanged && next === value) next = mapModel(value, tr.changes);
    return next;
  },
});

// ─────────────────────────── 调度器 ───────────────────────────

const MAX_LIVE_PREVIEW_SIZE = 1.5 * 1024 * 1024;

export class PreviewScheduler {
  private timer: number | undefined;
  private running = false;
  private pending = false;
  private revision = 0;

  constructor(private view: EditorView) {}

  schedule(): void {
    if (this.view.composing) {
      this.pending = true;
      return;
    }
    const size = this.view.state.doc.length;
    if (size > MAX_LIVE_PREVIEW_SIZE) return; // 超大文件关闭实时预览
    const delay = size <= 128 * 1024 ? 40 : size <= 512 * 1024 ? 120 : 300;
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.run(), delay);
  }

  force(): void {
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    void this.run();
  }

  cancel(): void {
    if (this.timer !== undefined) window.clearTimeout(this.timer);
  }

  private async run(): Promise<void> {
    if (this.view.composing) {
      this.pending = true;
      return;
    }
    if (this.running) {
      this.pending = true;
      return;
    }
    if (hasUncommittedTableEdit()) {
      // 有未回写输入：本次先不解析。commitNow 结束时会通过 previewResume 重新排队，
      // 不在这里做 150ms 无限空转，避免表格仅聚焦时预览被永久卡住。
      return;
    }
    this.running = true;
    const version = this.view.state.field(docVersionField);
    const text = this.view.state.doc.toString();
    const rev = ++this.revision;
    try {
      const model = await parseMarkdown(text, rev);
      if (rev !== this.revision) return;
      if (this.view.state.field(docVersionField) !== version) return;
      this.view.dispatch({ effects: setDocModel.of(model) });
    } catch (err) {
      console.error("[livePreview] parse failed", err);
    } finally {
      this.running = false;
      if (this.pending) {
        this.pending = false;
        this.schedule();
      }
    }
  }
}

// ─────────────────────────── 图片路径 ───────────────────────────

export function resolveImageSrc(src: string, docPath: string | null): string {
  if (/^(https?:|data:|blob:)/i.test(src)) return src;
  if (!docPath) return src;
  const clean = src.replace(/^<|>$/g, "");
  const decoded = decodePathComponent(clean);
  const abs = resolveImageFilePath(decoded, docPath);
  try {
    return convertFileSrc(abs);
  } catch {
    return src;
  }
}

// ─────────────────────────── Widgets ───────────────────────────

let katexPromise: Promise<typeof import("katex").default> | null = null;
function getKatex(): Promise<typeof import("katex").default> {
  katexPromise ??= import("katex").then((m) => m.default);
  return katexPromise;
}

let mermaidPromise: Promise<typeof import("mermaid").default> | null = null;
function getMermaid(): Promise<typeof import("mermaid").default> {
  mermaidPromise ??= import("mermaid").then((m) => m.default);
  return mermaidPromise;
}

class MermaidWidget extends WidgetType {
  constructor(
    readonly code: string,
    readonly from: number,
  ) {
    super();
  }

  eq(o: MermaidWidget): boolean {
    return o.code === this.code && o.from === this.from;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "cm-md-mermaid";
    wrap.textContent = tr("widget.mermaidLoading");
    const id = `mermaid-${Math.random().toString(36).slice(2)}`;
    void getMermaid().then(async (mermaid) => {
      try {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: "default",
          fontFamily: fontStackFor(getLang()),
        });
        const { svg } = await mermaid.render(id, this.code);
        if (wrap.isConnected) {
          wrap.innerHTML = svg;
          wrap.classList.add("cm-md-mermaid-rendered");
        }
      } catch (err) {
        if (wrap.isConnected) {
          wrap.textContent = tr("widget.mermaidError", { message: String(err) });
          wrap.classList.add("cm-md-mermaid-error");
        }
      }
    });
    wrap.addEventListener("click", () => {
      view.dispatch({ selection: { anchor: this.from } });
    });
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class TaskWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly from: number,
    readonly to: number,
  ) {
    super();
  }

  eq(o: TaskWidget): boolean {
    return o.checked === this.checked && o.from === this.from && o.to === this.to;
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = this.checked;
    box.className = "cm-md-task";
    box.addEventListener("click", (e) => {
      e.preventDefault();
      view.dispatch({
        changes: { from: this.from, to: this.to, insert: this.checked ? "[ ] " : "[x] " },
      });
    });
    return box;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

class BulletWidget extends WidgetType {
  constructor(
    readonly from: number,
    readonly to: number,
  ) {
    super();
  }

  eq(o: BulletWidget): boolean {
    return o.from === this.from && o.to === this.to;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement("span");
    el.className = "cm-md-bullet";
    el.textContent = "•";
    el.addEventListener("click", () => {
      // 光标要落在列表标记之后（- 之后），否则输入会变成「文字-」
      view.dispatch({ selection: { anchor: this.to } });
    });
    return el;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

class HrWidget extends WidgetType {
  constructor(readonly from: number) {
    super();
  }

  eq(o: HrWidget): boolean {
    return o.from === this.from;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement("span");
    el.className = "cm-md-hr-wrap";
    const hr = document.createElement("hr");
    hr.className = "cm-md-hr";
    el.appendChild(hr);
    el.addEventListener("click", () => view.dispatch({ selection: { anchor: this.from } }));
    return el;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly from: number,
  ) {
    super();
  }

  eq(o: ImageWidget): boolean {
    return o.src === this.src && o.alt === this.alt && o.from === this.from;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "cm-md-image";
    const img = document.createElement("img");
    img.src = this.src;
    img.alt = this.alt;
    img.loading = "lazy";
    img.addEventListener("error", () => {
      wrap.classList.add("cm-md-image-error");
      wrap.textContent = tr("widget.imageLoadError", { src: this.alt || this.src });
    });
    wrap.appendChild(img);
    wrap.addEventListener("click", () => {
      view.dispatch({ selection: { anchor: Math.min(this.from + 2, view.state.doc.length) } });
    });
    return wrap;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

class TableWidget extends WidgetType {
  constructor(
    readonly header: string[],
    readonly rows: string[][],
    readonly alignments: string[],
    readonly from: number,
  ) {
    super();
  }

  eq(o: TableWidget): boolean {
    return (
      o.from === this.from &&
      JSON.stringify(o.header) === JSON.stringify(this.header) &&
      JSON.stringify(o.rows) === JSON.stringify(this.rows) &&
      JSON.stringify(o.alignments) === JSON.stringify(this.alignments)
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "cm-md-table-wrap";
    const table = document.createElement("table");
    table.className = "cm-md-table";

    const applyAlign = (cell: HTMLTableCellElement, idx: number) => {
      const a = this.alignments[idx];
      if (a === "center") cell.style.textAlign = "center";
      else if (a === "right") cell.style.textAlign = "right";
    };

    if (this.header.length > 0) {
      const thead = document.createElement("thead");
      const tr = document.createElement("tr");
      this.header.forEach((text, i) => {
        const th = document.createElement("th");
        th.textContent = text;
        applyAlign(th, i);
        tr.appendChild(th);
      });
      thead.appendChild(tr);
      table.appendChild(thead);
    }

    const tbody = document.createElement("tbody");
    for (const row of this.rows) {
      const tr = document.createElement("tr");
      row.forEach((text, i) => {
        const td = document.createElement("td");
        td.textContent = text;
        applyAlign(td, i);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    wrap.addEventListener("click", () => {
      view.dispatch({ selection: { anchor: this.from } });
    });
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/// 按未转义竖线切分表格行；`\|` 还原为 `|`（提交时再统一转义）。
/// 表格单元格的行内 Markdown 渲染（显示态）：加粗/斜体/删除线/行内代码/链接/行内公式。
/// 先整体转义 HTML，再按白名单插入标签；链接 URL 做协议白名单。
function escapeHtmlCell(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
}

function sanitizeCellUrl(url: string): string {
  const u = url.trim();
  if (/^(https?:|mailto:|#|\/|\.\/|\.\.\/)/i.test(u)) return u;
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:/.test(u)) return u; // 无协议的相对路径
  return "#";
}

function renderInlineCell(raw: string): string {
  let s = escapeHtmlCell(raw);
  const codes: string[] = [];
  const maths: string[] = [];
  const links: string[] = [];
  const escaped: string[] = [];

  // 1) 反斜杠转义先占位，避免 \* 被当作强调
  s = s.replace(/\\([\\`*_{}\[\]()#+\-.!|$~])/g, (_, ch: string) => {
    escaped.push(ch);
    return `${escaped.length - 1}`;
  });
  // 2) 行内代码占位
  s = s.replace(/`([^`]+)`/g, (_, code: string) => {
    codes.push(`<code class="cm-cell-code">${code}</code>`);
    return `${codes.length - 1}`;
  });
  // 3) 链接占位（避免 URL 里的 _ / * 被强调规则破坏）
  s = s.replace(/\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, text: string, url: string) => {
    links.push(
      `<a href="${escapeHtmlCell(sanitizeCellUrl(url))}" target="_blank" rel="noreferrer">${text}</a>`,
    );
    return `${links.length - 1}`;
  });
  // 4) 行内公式占位（放在强调之前，避免 tex 里的 * 被解析）
  s = s.replace(/\$([^$]+)\$/g, (_, tex: string) => {
    maths.push(tex);
    return `${maths.length - 1}`;
  });
  // 5) 强调 / 删除线
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  s = s.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
  s = s.replace(/(^|[^_])_([^_\s][^_]*)_/g, "$1<em>$2</em>");
  // 6) 还原占位
  s = s.replace(/(\d+)/g, (_, i: string) => codes[Number(i)] ?? "");
  s = s.replace(/(\d+)/g, (_, i: string) => links[Number(i)] ?? "");
  s = s.replace(
    /(\d+)/g,
    (_, i: string) => `<span class="cm-cell-math" data-tex="${escapeHtmlCell(maths[Number(i)] ?? "")}"></span>`,
  );
  s = s.replace(/(\d+)/g, (_, i: string) => escapeHtmlCell(escaped[Number(i)] ?? ""));
  return s;
}

function decorateCellMath(el: HTMLElement): void {
  const nodes = Array.from(el.querySelectorAll<HTMLElement>(".cm-cell-math"));
  if (nodes.length === 0) return;
  void getKatex().then((katex) => {
    for (const n of nodes) {
      if (!n.isConnected) continue;
      const tex = n.dataset.tex ?? "";
      try {
        n.innerHTML = katex.renderToString(tex, {
          displayMode: false,
          throwOnError: false,
          strict: "ignore",
          trust: false,
        });
      } catch {
        n.textContent = `$${tex}$`;
      }
    }
  });
}

function caretToEnd(el: HTMLElement): void {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

/// Typora 式可编辑表格：始终渲染为带边框的网格，格子 contenteditable，
/// 输入防抖回写 Markdown 源码；右上角「＋」菜单增删行列/对齐。
///
/// 重要：单元格内容使用**原始 Markdown 源文本**（不是解析后的纯文本），
/// 未编辑的单元格按原文保留；只有实际修改过（modified=true）才回写源码。
class TableEditWidget extends WidgetType {
  private container!: HTMLElement;
  private tableEl!: HTMLTableElement;
  private rows: string[][];
  private alignments: string[];
  private active = { r: 0, c: 0 };
  private composing = false;
  private modified = false;
  private timer: number | undefined;
  private menu: HTMLElement | null = null;
  private view!: EditorView;
  private tableIndex: number;
  /** 当前处于编辑态（contenteditable 聚焦）的单元格，用于组合输入时强制取 DOM 文本 */
  private activeCellEl: HTMLElement | null = null;
  /** 本次 focus 由鼠标点击触发：不要强制把光标挪到格末 */
  private pointerFocusing = false;
  /** 单元格内第一次 ⌘A 已选中整格文字（再按一次选整表） */
  private cellSelectAll = false;
  /** 整表已选中（视觉高亮；Delete/Backspace 删除整张表） */
  private tableSelected = false;

  constructor(header: string[], rows: string[][], alignments: string[], tableIndex: number) {
    super();
    this.tableIndex = tableIndex;
    this.rows = [header.slice(), ...rows.map((r) => r.slice())];
    this.alignments = alignments.slice();
    if (this.alignments.length === 0) this.alignments = ["none"];
    for (const r of this.rows) {
      while (r.length < this.alignments.length) r.push("");
      r.length = this.alignments.length;
    }
    if (this.rows.length === 0) this.rows = [new Array(this.alignments.length).fill("")];
  }

  eq(o: TableEditWidget): boolean {
    return (
      JSON.stringify(o.rows) === JSON.stringify(this.rows) &&
      JSON.stringify(o.alignments) === JSON.stringify(this.alignments)
    );
  }

  toDOM(view: EditorView): HTMLElement {
    this.view = view;
    const wrap = document.createElement("div");
    wrap.className = "cm-md-table-edit";
    if (this.tableSelected) wrap.classList.add("cm-md-table-selected");
    const table = document.createElement("table");
    table.className = "cm-md-table cm-md-table-editable";
    wrap.appendChild(table);
    this.tableEl = table;
    this.container = wrap;

    const corner = document.createElement("button");
    corner.type = "button";
    corner.className = "cm-md-table-corner";
    corner.title = tr("table.cornerTitle");
    corner.textContent = "＋";
    corner.addEventListener("mousedown", (e) => e.preventDefault());
    corner.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.toggleMenu();
    });
    wrap.appendChild(corner);

    this.render();
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }

  // ── 渲染 ──
  private render(): void {
    const table = this.tableEl;
    table.innerHTML = "";
    const cols = this.alignments.length;
    const thead = document.createElement("thead");
    const htr = document.createElement("tr");
    for (let c = 0; c < cols; c++) htr.appendChild(this.cell(0, c, "th"));
    thead.appendChild(htr);
    table.appendChild(thead);
    const tbody = document.createElement("tbody");
    for (let r = 1; r < this.rows.length; r++) {
      const tr = document.createElement("tr");
      for (let c = 0; c < cols; c++) tr.appendChild(this.cell(r, c, "td"));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
  }

  private cell(r: number, c: number, tag: "th" | "td"): HTMLTableCellElement {
    const el = document.createElement(tag);
    el.contentEditable = "true";
    el.spellcheck = false;
    el.className = "cm-md-cell";
    this.setDisplay(el, r, c);
    const align = this.alignments[c];
    if (align === "center") el.style.textAlign = "center";
    else if (align === "right") el.style.textAlign = "right";
    el.addEventListener("focus", () => {
      this.enterEdit(el, r, c);
      // 鼠标点击保留用户点击位置；Tab/程序聚焦才把光标放到格末
      if (!this.pointerFocusing && el.classList.contains("cm-md-cell-editing")) caretToEnd(el);
    });
    // 后台窗口下 WebView2 可能抑制 focus 事件；mousedown 也要能进入编辑态并记录 active。
    // 仅响应左键：右键不会获得焦点，不能让它把 activeCellEl 设成永远“编辑中”。
    el.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      this.pointerFocusing = true;
      this.cellSelectAll = false;
      this.setTableSelected(false);
      this.enterEdit(el, r, c);
      // focus 事件在本次 mousedown 默认动作里同步触发，之后复位
      window.setTimeout(() => {
        this.pointerFocusing = false;
      }, 0);
    });
    el.addEventListener("input", () => {
      this.cellSelectAll = false;
      this.setTableSelected(false);
      this.setCell(r, c, el.textContent ?? "");
      this.markModified();
    });
    el.addEventListener("compositionstart", () => {
      this.composing = true;
      this.cellSelectAll = false;
      this.setTableSelected(false);
      // 有些输入法组合期不派发 input，这里先登记，保证 flush 能找到这个 widget
      activeTableWidget = this;
    });
    el.addEventListener("compositionend", () => {
      this.composing = false;
      // 已失焦（blur 已处理并恢复显示态）时不再回写，避免把渲染后的富文本当源码
      if (!el.classList.contains("cm-md-cell-editing")) return;
      // 兜底：组合结束时同步一次 DOM 文本（部分输入法组合期不派发 input）
      this.setCell(r, c, el.textContent ?? "");
      this.markModified();
    });
    el.addEventListener("blur", () => {
      this.cellSelectAll = false;
      this.setTableSelected(false);
      // IME 组合未结束就失焦：WKWebView 可能收不到 compositionend，
      // 必须复位 composing 并落一次盘，否则 PreviewScheduler 会被永久卡死。
      if (this.composing) {
        this.composing = false;
        if (el.isConnected) this.setCell(r, c, el.textContent ?? "");
        this.modified = true;
      }
      // 退出编辑态：恢复富文本显示（未修改时也不 dispatch）
      el.classList.remove("cm-md-cell-editing");
      if (el.isConnected) this.setDisplay(el, r, c);
      this.flushCommit(true);
      if (this.activeCellEl === el) this.activeCellEl = null;
    });
    el.addEventListener("keydown", (e) => this.onCellKey(e, el, r, c));
    // 任意单元格右键：直接对该格增删行/列
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.openCellMenu(e, r, c);
    });
    el.addEventListener("click", (e) => {
      // 显示态里的链接不直接跳转，先进入编辑态
      const link = (e.target as HTMLElement).closest("a");
      if (link && !el.classList.contains("cm-md-cell-editing")) {
        e.preventDefault();
        el.focus();
      }
    });
    el.addEventListener("paste", (e) => {
      const text = e.clipboardData?.getData("text/plain");
      if (text && /[\r\n]/.test(text)) {
        e.preventDefault();
        document.execCommand("insertText", false, text.replace(/\r?\n/g, " "));
      }
    });
    return el;
  }

  /** 非编辑态：渲染单元格富文本（加粗/代码/链接/公式等）。 */
  private setDisplay(el: HTMLElement, r: number, c: number): void {
    el.innerHTML = renderInlineCell(this.rows[r]?.[c] ?? "");
    decorateCellMath(el);
  }

  private setCell(r: number, c: number, text: string): void {
    while (this.rows.length <= r) this.rows.push(new Array(this.alignments.length).fill(""));
    while (this.rows[r].length <= c) this.rows[r].push("");
    this.rows[r][c] = text;
  }

  private onCellKey(e: KeyboardEvent, el: HTMLElement, r: number, c: number): void {
    // ⌘Z / ⇧⌘Z：先把单元格防抖写入文档，再由 CM 的历史处理撤销/重做
    const modZ =
      e.key.toLowerCase() === "z" &&
      !e.altKey &&
      (isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
    if (modZ) {
      // CM 会忽略表格 widget 内的事件（ignoreEvent=true），不能依赖冒泡：
      // 先落盘单元格防抖，再显式执行 CM 的撤销/重做。
      e.preventDefault();
      e.stopPropagation();
      this.cellSelectAll = false;
      this.setTableSelected(false);
      this.flushCommit(true);
      (e.shiftKey ? cmRedo : cmUndo)(this.view);
      this.view.focus();
      return;
    }
    // ⌘A（Win 为 Ctrl+A）：第一次选整格文字，再按一次选整表
    const modA =
      e.key.toLowerCase() === "a" &&
      !e.shiftKey &&
      !e.altKey &&
      (isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
    if (modA) {
      e.preventDefault();
      e.stopPropagation();
      // 核对原生选区是否仍覆盖整格（第一次 ⌘A 后按方向键会失效）
      const selection = window.getSelection();
      const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
      const covers =
        !!range &&
        cellSelectionCovers(
          range.toString(),
          el.textContent ?? "",
          range.collapsed,
          el.contains(range.commonAncestorContainer),
        );
      if (this.tableSelected) {
        this.setTableSelected(false);
        this.selectCellText(el);
        this.cellSelectAll = true;
      } else if (this.cellSelectAll && covers) {
        this.cellSelectAll = false;
        this.setTableSelected(true);
      } else {
        this.selectCellText(el);
        this.cellSelectAll = true;
      }
      return;
    }
    // 整表选中态下 Delete/Backspace 删除整张表
    if (
      this.tableSelected &&
      (e.key === "Backspace" || e.key === "Delete") &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      e.preventDefault();
      e.stopPropagation();
      this.deleteWholeTable();
      return;
    }
    // 光标/选区移动后，第一次 ⌘A 的“整格选中”状态失效
    if (
      ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].includes(
        e.key,
      )
    ) {
      this.cellSelectAll = false;
      this.setTableSelected(false);
    }
    // 其它按键（Tab/字符等）取消整表选中态
    if (this.tableSelected) {
      this.cellSelectAll = false;
      this.setTableSelected(false);
    }
    if (e.key === "Tab") {
      e.preventDefault();
      this.focusCell(r, c + (e.shiftKey ? -1 : 1));
      return;
    }
    if (e.key === "Enter" && !e.isComposing && !this.composing) {
      e.preventDefault();
      this.insertRow(r + 1);
      this.commitNow(() => this.focusCell(r + 1, c));
    }
  }

  /** 选中当前单元格的全部文字（与浏览器 Cmd+A 的语义一致）。 */
  private selectCellText(el: HTMLElement): void {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  private setTableSelected(on: boolean): void {
    this.tableSelected = on;
    if (this.container) this.container.classList.toggle("cm-md-table-selected", on);
  }

  /** 删除整张表（markdown 源码整段删除，可撤销），光标落在表格原位置。 */
  private deleteWholeTable(): void {
    this.cellSelectAll = false;
    this.setTableSelected(false);
    this.flushCommit(true);
    const range = this.sourceRange();
    // 先结束单元格编辑（blur 清掉 activeCellEl），否则 blockDecoField 会因
    // hasPendingTableEdit 只做位置映射，删表后 widget 可能残留在界面上。
    this.view.focus();
    if (!range) return;
    const target = tableDeleteRange(this.view.state.doc.toString(), range.from, range.to);
    this.view.dispatch({
      changes: { from: target.from, to: target.to, insert: "" },
      selection: { anchor: target.from },
    });
  }

  /** 进入编辑态：记录 active，显示该格原始 Markdown。 */
  private enterEdit(el: HTMLElement, r: number, c: number): void {
    if (this.activeCellEl !== el) {
      this.cellSelectAll = false;
      this.setTableSelected(false);
    }
    this.active = { r, c };
    this.activeCellEl = el;
    // 供块级插入定位：鼠标点进来的表格也算“刚交互过的表”
    activeTableWidget = this;
    if (!el.classList.contains("cm-md-cell-editing")) {
      el.classList.add("cm-md-cell-editing");
      el.textContent = this.rows[r]?.[c] ?? "";
    }
  }

  private focusCell(r: number, c: number): void {
    const cols = this.alignments.length;
    if (c < 0) {
      r -= 1;
      c = cols - 1;
    }
    if (c >= cols) {
      r += 1;
      c = 0;
    }
    if (r < 0) r = 0;
    while (r >= this.rows.length) this.insertRow(this.rows.length);
    this.active = { r, c };
    const cells = this.tableEl.querySelectorAll<HTMLElement>(".cm-md-cell");
    const el = cells[r * cols + c];
    if (el) {
      this.enterEdit(el, r, c);
      el.focus();
      caretToEnd(el);
    }
  }

  // ── 行列操作 ──
  private insertRow(at: number): void {
    if (at < 1) return; // 表头行上方不能插入数据行
    const r = Math.min(this.rows.length, at);
    this.rows.splice(r, 0, new Array(this.alignments.length).fill(""));
    this.markModified();
    this.render();
  }

  private deleteRow(r: number): void {
    // 操作函数内再次检查（与两个菜单共用 tableOps 规则）
    if (!canDeleteRow(r, this.rows.length)) return;
    this.rows.splice(r, 1);
    this.markModified();
    this.render();
  }

  private insertCol(at: number): void {
    const c = Math.max(0, Math.min(this.alignments.length, at));
    for (const row of this.rows) row.splice(c, 0, "");
    this.alignments.splice(c, 0, "none");
    this.markModified();
    this.render();
  }

  private deleteCol(c: number): void {
    if (!canDeleteCol(this.alignments.length)) return;
    const cc = Math.max(0, Math.min(this.alignments.length - 1, c));
    for (const row of this.rows) row.splice(cc, 1);
    this.alignments.splice(cc, 1);
    this.markModified();
    this.render();
  }

  private setAlign(c: number, a: string): void {
    if (c < 0 || c >= this.alignments.length) return;
    this.alignments[c] = a;
    this.markModified();
    this.render();
  }

  // ── 右上角菜单 ──
  private toggleMenu(): void {
    if (this.menu) {
      this.closeMenu();
      return;
    }
    const m = document.createElement("div");
    m.className = "cm-md-table-menu";
    const { r, c } = this.active;
    this.container.dataset.activeR = String(r);
    this.container.dataset.activeC = String(c);
    // 与右键菜单共用同一组可用性判断
    const avail = tableOpsAvailability(r, this.rows.length, this.alignments.length);
    const add = (label: string, fn: () => void, enabled = true) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.title = label;
      b.disabled = !enabled;
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        fn();
        this.commitNow();
        this.closeMenu();
        // render() 重建了整表 DOM，焦点已丢：恢复到原活动格附近，避免焦点飞出表格
        this.focusCell(
          Math.max(0, Math.min(this.active.r, this.rows.length - 1)),
          Math.max(0, Math.min(this.active.c, this.alignments.length - 1)),
        );
      });
      m.appendChild(b);
    };
    add(tr("tableMenu.insertRowAbove"), () => this.insertRow(r), avail.insertRowAbove);
    add(tr("tableMenu.insertRowBelow"), () => this.insertRow(r + 1), avail.insertRowBelow);
    add(tr("tableMenu.deleteRow"), () => this.deleteRow(r), avail.deleteRow);
    add(tr("tableMenu.insertColLeft"), () => this.insertCol(c), avail.insertColLeft);
    add(tr("tableMenu.insertColRight"), () => this.insertCol(c + 1), avail.insertColRight);
    add(tr("tableMenu.deleteCol"), () => this.deleteCol(c), avail.deleteCol);
    add(tr("tableMenu.alignLeft"), () => this.setAlign(c, "left"));
    add(tr("tableMenu.alignCenter"), () => this.setAlign(c, "center"));
    add(tr("tableMenu.alignRight"), () => this.setAlign(c, "right"));
    this.container.appendChild(m);
    this.menu = m;
  }

  private closeMenu(): void {
    this.menu?.remove();
    this.menu = null;
  }

  /** 单元格右键菜单：作用于被点击的格子，而不是上次的活动格。 */
  private openCellMenu(event: MouseEvent, r: number, c: number): void {
    this.active = { r, c };
    const avail = tableOpsAvailability(r, this.rows.length, this.alignments.length);
    const focusAfter = (fr: number, fc: number) => {
      this.commitNow();
      this.focusCell(
        Math.max(0, Math.min(fr, this.rows.length - 1)),
        Math.max(0, Math.min(fc, this.alignments.length - 1)),
      );
    };
    showContextMenu(event.clientX, event.clientY, [
      {
        label: tr("tableMenu.insertRowAbove"),
        disabled: !avail.insertRowAbove,
        run: () => {
          this.insertRow(r);
          focusAfter(r, c);
        },
      },
      {
        label: tr("tableMenu.insertRowBelow"),
        disabled: !avail.insertRowBelow,
        run: () => {
          this.insertRow(r + 1);
          focusAfter(r, c);
        },
      },
      {
        label: tr("tableMenu.deleteRow"),
        disabled: !avail.deleteRow,
        run: () => {
          this.deleteRow(r);
          focusAfter(r, c);
        },
      },
      "sep",
      {
        label: tr("tableMenu.insertColLeft"),
        disabled: !avail.insertColLeft,
        run: () => {
          this.insertCol(c);
          focusAfter(r, c);
        },
      },
      {
        label: tr("tableMenu.insertColRight"),
        disabled: !avail.insertColRight,
        run: () => {
          this.insertCol(c + 1);
          focusAfter(r, c);
        },
      },
      {
        label: tr("tableMenu.deleteCol"),
        disabled: !avail.deleteCol,
        run: () => {
          this.deleteCol(c);
          focusAfter(r, c);
        },
      },
      "sep",
      {
        label: tr("tableMenu.deleteTable"),
        run: () => this.deleteWholeTable(),
      },
    ]);
  }

  // ── 回写源码 ──
  private scheduleCommit(): void {
    // 组合输入中也要登记：否则 flush 入口找不到这个 widget
    activeTableWidget = this;
    if (this.composing) return;
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.commitNow(), 350);
  }

  /** 结构操作（增删行列/对齐）也要登记并排队回写，避免未输入字符时切标签丢行 */
  private markModified(): void {
    this.modified = true;
    this.scheduleCommit();
  }

  /** 是否有未提交/正在编辑的内容：此时不应重建表格 widget。 */
  hasPendingWork(): boolean {
    // 已卸载（切标签/关闭）的 widget 不再阻塞解析
    if (!this.view || !this.container?.isConnected) return false;
    return this.modified || this.composing || this.isEditing();
  }

  /** 当前 widget 对应的表格源码区间；已卸载时返回 null。 */
  sourceRange(): { from: number; to: number } | null {
    if (!this.view || !this.container?.isConnected) return null;
    let pos: number | null = null;
    try {
      pos = this.view.posAtDOM(this.container);
    } catch {
      pos = null;
    }
    const model = this.view.state.field(docModelField, false);
    return model ? pickTableRange(model.tables, pos, this.tableIndex, this.view.state.doc.length) : null;
  }

  /** 是否有真正未回写的内容（不含仅聚焦）：解析可继续，避免永久卡住。 */
  hasUncommittedWork(): boolean {
    if (!this.view || !this.container?.isConnected) return false;
    return this.modified || this.composing;
  }

  isEditing(): boolean {
    return (
      this.activeCellEl != null &&
      this.activeCellEl.isConnected &&
      document.activeElement === this.activeCellEl
    );
  }

  /** 组合输入/强制 flush 时，单元格 DOM 文本可能比 this.rows 新，先同步回来。 */
  private captureActiveCell(): void {
    const el = this.activeCellEl;
    if (el && el.isConnected && el.classList.contains("cm-md-cell-editing")) {
      const text = el.textContent ?? "";
      if (text !== (this.rows[this.active.r]?.[this.active.c] ?? "")) this.modified = true;
      this.setCell(this.active.r, this.active.c, text);
    }
  }

  flushCommit(force = false): void {
    // 普通 flush 遇组合输入不杀定时器（compositionend 会重新排）；强制 flush 必须落盘
    if (this.composing && !force) return;
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = undefined;
    this.commitNow(undefined, force);
  }

  destroy(): void {
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = undefined;
    this.menu?.remove();
    if (activeTableWidget === this) activeTableWidget = null;
  }

  private commitNow(after?: () => void, force = false): void {
    try {
      this.commitNowInner(after, force);
    } finally {
      // 回写结束（无论有无 dispatch）都让预览解析重新排一次
      previewResume?.();
    }
  }

  private commitNowInner(after?: () => void, force = false): void {
    if (this.composing && !force) return;
    if (force) this.captureActiveCell();
    if (!this.modified) {
      after?.();
      return;
    }
    if (!this.view || !this.container?.isConnected) {
      after?.();
      return;
    }
    const doc = this.view.state.doc;
    let pos: number | null = null;
    try {
      pos = this.view.posAtDOM(this.container);
    } catch {
      pos = null;
    }
    // 用解析模型里的精确表格区间回写：不再靠「首尾竖线」盲扫文档行，
    // 因而支持无外框竖线的 GFM 表格，也不会吞并相邻的 |...| 行。
    const model = this.view.state.field(docModelField, false);
    const target = model ? pickTableRange(model.tables, pos, this.tableIndex, doc.length) : null;
    if (!target || target.to <= target.from) {
      after?.();
      return;
    }
    // TableModel.to 可能把表格末行的换行也包进来；保留它，避免和后续段落/空行粘连
    let to = target.to;
    if (doc.sliceString(to - 1, to) === "\n") {
      to--;
      if (to > target.from && doc.sliceString(to - 1, to) === "\r") to--;
    }
    if (to <= target.from) {
      after?.();
      return;
    }
    const text = this.buildSource();
    if (doc.sliceString(target.from, to) === text) {
      this.modified = false;
      after?.();
      return;
    }
    // 不显式传 selection：让 CM 按 changes 自动映射选区。
    // 传旧 selection（旧文档坐标）在表格变短时会抛 RangeError 并丢弃本次编辑。
    this.view.dispatch({
      changes: { from: target.from, to, insert: text },
      annotations: selfTableEdit.of(true),
    });
    this.modified = false;
    requestAnimationFrame(() => after?.());
  }

  private buildSource(): string {
    return buildTableSource(this.rows, this.alignments);
  }
}

/// 当前有未回写防抖的表格 widget（同一时刻只有一个单元格在编辑）。
let activeTableWidget: TableEditWidget | null = null;

/// 表格回写结束后恢复预览解析的回调（由 editor.ts 注入 scheduler.schedule）。
let previewResume: (() => void) | null = null;

/** 表格是否仍有未提交输入/正在编辑：此时不能重建表格 DOM。 */
function hasPendingTableEdit(): boolean {
  return activeTableWidget?.hasPendingWork() ?? false;
}

/** 是否真有未回写内容（不含仅聚焦）：此时推迟预览解析。 */
function hasUncommittedTableEdit(): boolean {
  return activeTableWidget?.hasUncommittedWork() ?? false;
}

/** 由 editor.ts 注入：表格回写结束后重新排一次预览解析。 */
export function setTablePreviewResume(cb: () => void): void {
  previewResume = cb;
}

/**
 * 保存 / 切标签 / 退出 / 切源码前同步回写表格防抖。
 * force=true 时即使处于 IME 组合态也先读单元格 DOM 并落盘，绝不静默丢弃。
 */
export function flushPendingTableEdit(): void {
  activeTableWidget?.flushCommit(true);
}

/** 非强制 flush：组合输入中跳过（自动保存用，不打断 IME）。 */
export function flushPendingTableEditSoft(): void {
  activeTableWidget?.flushCommit(false);
}

/**
 * 块级插入定位：CM 选区落在表格源码内（如搜索命中/源码模式残留），
 * 或刚交互过的表格（点击单元格不会更新 CM 选区）时，插入点取该表末尾。
 */
function blockInsertAnchor(view: EditorView): number | null {
  const state = view.state;
  const sel = state.selection.main;
  const model = state.field(docModelField, false);
  if (model) {
    const point = tableInsertPoint(sel.from, sel.to, model.tables, state.doc.length);
    if (point != null) return point;
  }
  const end = activeTableWidget?.sourceRange()?.to;
  return end == null ? null : Math.min(end, state.doc.length);
}

/** 用户点到正文时调用：下一次块级插入不再锚在旧表格。 */
export function clearTableInsertContext(): void {
  activeTableWidget = null;
}

setBlockInsertHooks({ flush: flushPendingTableEdit, anchor: blockInsertAnchor });

function mathWidget(tex: string, display: boolean, from: number, displayClass: string): HTMLElement {
  const el = document.createElement(display ? "div" : "span");
  el.className = display ? `cm-md-math-block ${displayClass}` : `cm-md-math-inline ${displayClass}`;
  el.textContent = tex;
  el.setAttribute("title", tex);
  void getKatex().then((katex) => {
    if (!el.isConnected) return;
    try {
      el.innerHTML = katex.renderToString(tex, {
        displayMode: display,
        throwOnError: false,
        strict: "ignore",
        trust: false,
        maxSize: 10,
      });
      el.classList.add("cm-md-math-rendered");
    } catch {
      el.textContent = tex;
    }
  });
  void from;
  return el;
}

class InlineMathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly from: number,
  ) {
    super();
  }

  eq(o: InlineMathWidget): boolean {
    return o.tex === this.tex && o.from === this.from;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = mathWidget(this.tex, false, this.from, "cm-md-inline-math");
    el.addEventListener("click", () => {
      view.dispatch({ selection: { anchor: Math.min(this.from + 1, view.state.doc.length) } });
    });
    return el;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

class BlockMathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly from: number,
  ) {
    super();
  }

  eq(o: BlockMathWidget): boolean {
    return o.tex === this.tex && o.from === this.from;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = mathWidget(this.tex, true, this.from, "cm-md-block-math");
    el.addEventListener("click", () => {
      view.dispatch({ selection: { anchor: Math.min(this.from + 2, view.state.doc.length) } });
    });
    return el;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

class FenceLangWidget extends WidgetType {
  constructor(
    readonly lang: string,
    readonly contentFrom: number,
    readonly contentTo: number,
    readonly from: number,
  ) {
    super();
  }

  eq(o: FenceLangWidget): boolean {
    return (
      o.lang === this.lang &&
      o.contentFrom === this.contentFrom &&
      o.contentTo === this.contentTo &&
      o.from === this.from
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement("span");
    el.className = "cm-md-fence-lang";
    const label = document.createElement("span");
    label.textContent = this.lang || "code";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = tr("editor.copy");
    copy.addEventListener("click", (e) => {
      e.stopPropagation();
      const text = view.state.doc.sliceString(this.contentFrom, this.contentTo);
      void navigator.clipboard.writeText(text).then(() => {
        copy.textContent = tr("editor.copied");
        window.setTimeout(() => (copy.textContent = tr("editor.copy")), 1200);
      });
    });
    el.appendChild(label);
    el.appendChild(copy);
    el.addEventListener("click", () => view.dispatch({ selection: { anchor: this.from } }));
    return el;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

// ─────────────────────────── 装饰构建 ───────────────────────────

export interface PreviewConfig {
  getDocPath(): string | null;
}

function blockClass(kind: BlockSpan["kind"], b: BlockSpan): string | null {
  switch (kind) {
    case "heading":
      return `cm-md-line-heading cm-md-h${b.headingLevel ?? 1}`;
    case "blockquote":
      return "cm-md-line-quote";
    case "listItem":
      return "cm-md-line-list";
    case "codeBlock":
      return "cm-md-line-code";
    case "mermaid":
      return "cm-md-line-mermaid";
    case "table":
      return "cm-md-line-table";
    case "mathBlock":
      return "cm-md-line-math";
    case "hr":
      return "cm-md-line-hr";
    default:
      return null;
  }
}

function inlineClass(kind: InlineSpan["kind"]): string | null {
  switch (kind) {
    case "strong":
      return "cm-md-strong";
    case "em":
      return "cm-md-em";
    case "strike":
      return "cm-md-strike";
    case "code":
      return "cm-md-code";
    case "link":
      return "cm-md-link";
    default:
      return null;
  }
}

function selectionTouches(state: EditorState, from: number, to: number): boolean {
  for (const r of state.selection.ranges) {
    if (r.from <= to && r.to >= from) return true;
  }
  return false;
}

export function buildDecorations(view: EditorView, model: DocModel, config: PreviewConfig): {
  decos: DecorationSet;
  atomic: DecorationSet;
} {
  const state = view.state;
  const doc = state.doc;
  const decos: Range<Decoration>[] = [];
  const replaces: { from: number; to: number; deco: Decoration }[] = [];
  const atomic: Range<Decoration>[] = [];

  const inView = (_from: number, _to: number) => true; // 正确性优先：CM 会渲染视口外一屏，过滤会漏装饰

  const pushLine = (lineFrom: number, cls: string) => {
    if (lineFrom >= 0 && lineFrom <= doc.length) {
      decos.push(Decoration.line({ class: cls }).range(lineFrom));
    }
  };

  const addReplace = (from: number, to: number, deco: Decoration) => {
    if (to <= from) return;
    replaces.push({ from, to, deco });
  };

  const activeBlock = (b: BlockSpan) => selectionTouches(state, b.from, b.to);

  for (const b of model.blocks) {
    if (!inView(b.from, b.to)) continue;
    const active = activeBlock(b);

    const cls = blockClass(b.kind, b);
    if (cls) {
      let line = doc.lineAt(Math.min(b.from, doc.length));
      const endLine = doc.lineAt(Math.min(Math.max(b.to - 1, b.from), doc.length));
      while (true) {
        pushLine(line.from, cls);
        if (line.number >= endLine.number) break;
        line = doc.line(line.number + 1);
      }
    }

    // 块级标记
    if (
      (b.kind === "heading" ||
        b.kind === "blockquote" ||
        b.kind === "listItem" ||
        b.kind === "footnoteDef") &&
      !active
    ) {
      for (let i = 0; i < b.markerRanges.length; i++) {
        const r = b.markerRanges[i];
        const isTask = b.kind === "listItem" && b.taskChecked != null && i === b.markerRanges.length - 1;
        const isBullet = b.kind === "listItem" && b.listOrdered === false && i === 0;
        if (isTask) {
          addReplace(r.from, r.to, Decoration.replace({
            widget: new TaskWidget(b.taskChecked === true, r.from, r.to),
          }));
        } else if (isBullet) {
          addReplace(r.from, r.to, Decoration.replace({ widget: new BulletWidget(r.from, r.to) }));
        } else if (b.kind === "listItem" && b.listOrdered === true && i === 0) {
          // 有序列表保留序号，只做淡显
          decos.push(Decoration.mark({ class: "cm-md-ol-number" }).range(r.from, r.to));
        } else {
          addReplace(r.from, r.to, Decoration.replace({}));
        }
      }
    } else if (active) {
      for (const r of b.markerRanges) {
        decos.push(Decoration.mark({ class: "cm-md-marker" }).range(r.from, r.to));
      }
    }

    // 代码围栏：非活动时隐藏围栏行，换成语言标签
    if ((b.kind === "codeBlock" || b.kind === "mermaid") && !active) {
      const firstLine = doc.lineAt(Math.min(b.from, doc.length));
      const lastLine = doc.lineAt(Math.min(Math.max(b.to - 1, b.from), doc.length));
      const contentFrom = b.contentFrom ?? firstLine.to;
      const contentTo = b.contentTo ?? lastLine.from;
      addReplace(
        firstLine.from,
        firstLine.to,
        Decoration.replace({
          widget: new FenceLangWidget(b.codeLang ?? (b.kind === "mermaid" ? "mermaid" : ""), contentFrom, contentTo, firstLine.from),
        }),
      );
      if (lastLine.number > firstLine.number) {
        addReplace(lastLine.from, lastLine.to, Decoration.replace({}));
      }
    }

    // 分割线
    if (b.kind === "hr" && !active) {
      const firstLine = doc.lineAt(Math.min(b.from, doc.length));
      addReplace(firstLine.from, firstLine.to, Decoration.replace({ widget: new HrWidget(firstLine.from) }));
    }

    // 注意：块级替换（block: true）必须由 StateField 提供（CM6 限制），
    // 块公式在 blockDecoField 中处理，这里不再生成。
  }

  // 行内
  for (const i of model.inlines) {
    if (!inView(i.from, i.to)) continue;
    const active = selectionTouches(state, i.from, i.to);

    if (i.kind === "image") {
      if (!active) {
        const src = resolveImageSrc(i.url ?? "", config.getDocPath());
        addReplace(i.from, i.to, Decoration.replace({ widget: new ImageWidget(src, i.alt ?? "", i.from) }));
      } else {
        decos.push(Decoration.mark({ class: "cm-md-image-source" }).range(i.from, i.to));
      }
      continue;
    }

    if (i.kind === "inlineMath") {
      if (!active) {
        addReplace(i.from, i.to, Decoration.replace({ widget: new InlineMathWidget(i.tex ?? "", i.from) }));
      } else {
        decos.push(Decoration.mark({ class: "cm-md-marker" }).range(i.from, i.to));
      }
      continue;
    }

    if (!active) {
      for (const r of i.markerRanges) addReplace(r.from, r.to, Decoration.replace({}));
    } else {
      for (const r of i.markerRanges) {
        decos.push(Decoration.mark({ class: "cm-md-marker" }).range(r.from, r.to));
      }
    }

    const cls = inlineClass(i.kind);
    if (cls && i.contentTo > i.contentFrom) {
      const attrs = i.kind === "link" ? { "data-url": i.url ?? "", title: i.url ?? "" } : undefined;
      decos.push(Decoration.mark({ class: cls, attributes: attrs }).range(i.contentFrom, i.contentTo));
    }
  }

  // 排序 + 去重叠（Decoration.replace 不允许重叠）
  replaces.sort((a, b) => a.from - b.from || a.to - b.to);
  let lastTo = -1;
  for (const r of replaces) {
    if (r.from < lastTo) continue;
    decos.push(r.deco.range(r.from, r.to));
    atomic.push(Decoration.replace({}).range(r.from, r.to));
    lastTo = r.to;
  }

  decos.sort((a, b) => a.from - b.from || a.to - b.to);
  return { decos: Decoration.set(decos, true), atomic: Decoration.set(atomic, true) };
}

// ─────────────────────────── 块级装饰（StateField） ───────────────────────────

function buildBlockDecorations(state: EditorState, config: PreviewConfig): DecorationSet {
  const doc = state.doc;
  const model = state.field(docModelField);
  const ranges: Range<Decoration>[] = [];

  for (const b of model.blocks) {
    // 删表/删块后旧 model 只做过位置映射，区块可能收敛成零长度；
    // 等下一次解析前先跳过，避免生成非法的空 block 装饰。
    if (b.to <= b.from) continue;
    if (b.kind === "mathBlock") {
      if (selectionTouches(state, b.from, b.to)) continue;
      const firstLine = doc.lineAt(Math.min(b.from, doc.length));
      const lastLine = doc.lineAt(Math.min(Math.max(b.to - 1, b.from), doc.length));
      const tex = model.mathBlocks.find((m) => m.index === b.mathIndex)?.tex ?? "";
      ranges.push(
        Decoration.replace({
          widget: new BlockMathWidget(tex, firstLine.from),
          block: true,
        }).range(firstLine.from, lastLine.to),
      );
      continue;
    }

    if (b.kind === "mermaid") {
      if (selectionTouches(state, b.from, b.to)) continue;
      if (b.contentFrom == null || b.contentTo == null) continue;
      const code = doc.sliceString(b.contentFrom, b.contentTo);
      if (!code.trim()) continue;
      const firstLine = doc.lineAt(Math.min(b.from, doc.length));
      const lastLine = doc.lineAt(Math.min(Math.max(b.to - 1, b.from), doc.length));
      ranges.push(
        Decoration.replace({
          widget: new MermaidWidget(code, firstLine.from),
          block: true,
        }).range(firstLine.from, lastLine.to),
      );
      continue;
    }

    if (b.kind === "table") {
      const tm: TableModel | undefined = model.tables.find((t) => t.index === b.tableIndex);
      if (!tm) continue;
      const firstLine = doc.lineAt(Math.min(b.from, doc.length));
      const lastLine = doc.lineAt(Math.min(Math.max(b.to - 1, b.from), doc.length));
      const lineTexts: string[] = [];
      for (let n = firstLine.number; n <= lastLine.number; n++) {
        lineTexts.push(doc.line(n).text);
      }
      // 列表内/列表同行/引用/缩进的表格：回写不做前缀保真，一律回退普通文本编辑
      if (hasTablePrefix(b.from, firstLine.from, lineTexts)) continue;
      // 按块起点切片：表格前面可能有列表标记等前缀
      const raw = parseTableSource(
        doc.sliceString(Math.min(b.from, lastLine.to), lastLine.to),
        tm.alignments.length,
      );
      // 超宽行 / 不规则行无法保真回写：回退源码编辑，绝不截断数据
      if (!raw) continue;
      ranges.push(
        Decoration.replace({
          widget: new TableEditWidget(raw.header, raw.rows, tm.alignments, tm.index),
          block: true,
        }).range(firstLine.from, lastLine.to),
      );
    }
  }

  void config;
  ranges.sort((a, b) => a.from - b.from);
  return Decoration.set(ranges, true);
}

export const blockDecoField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    // 表格内部编辑 / 有未提交输入或正在编辑单元格：只映射位置，保留 widget DOM，
    // 否则 setDocModel、refreshPreview、选区变化都会重建并销毁用户刚输入的内容。
    // 撤销/重做必须重建，否则表格 DOM 与文档脱节，再输入会把撤销结果反向覆盖
    const undoRedo = tr.isUserEvent("undo") || tr.isUserEvent("redo");
    if (tr.annotation(selfTableEdit) || (hasPendingTableEdit() && !undoRedo)) {
      return value.map(tr.changes);
    }
    const forced =
      tr.selection != null ||
      tr.docChanged ||
      tr.effects.some((e) => e.is(setDocModel) || e.is(refreshPreview));
    if (!forced) return value;
    try {
      return buildBlockDecorations(tr.state, { getDocPath: () => null });
    } catch (err) {
      console.error("[livePreview] block decorations failed", err);
      return Decoration.none;
    }
  },
});

// ─────────────────────────── ViewPlugin ───────────────────────────

class LivePreviewPlugin {
  decos: DecorationSet = Decoration.none;
  atomic: DecorationSet = Decoration.none;

  constructor(
    private view: EditorView,
    private config: PreviewConfig,
  ) {
    this.rebuild();
  }

  update(u: ViewUpdate): void {
    if (u.view.composing) return;
    const modelChanged =
      u.startState.field(docModelField) !== u.state.field(docModelField);
    const forced = u.transactions.some((tr) =>
      tr.effects.some((e) => e.is(refreshPreview)),
    );
    if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged || modelChanged || forced) {
      this.rebuild();
    }
  }

  private rebuild(): void {
    try {
      const { decos, atomic } = buildDecorations(
        this.view,
        this.view.state.field(docModelField),
        this.config,
      );
      this.decos = decos;
      this.atomic = atomic;
    } catch (err) {
      console.error("[livePreview] rebuild failed", err);
    }
  }
}

export function livePreviewExtension(config: PreviewConfig) {
  const plugin = ViewPlugin.fromClass(
    class extends LivePreviewPlugin {
      constructor(view: EditorView) {
        super(view, config);
      }
    },
    {
      decorations: (p) => p.decos,
    },
  );

  return [
    docVersionField,
    docModelField,
    blockDecoField,
    EditorView.decorations.from(blockDecoField),
    plugin,
    EditorView.atomicRanges.of(
      (view) => view.plugin(plugin)?.atomic ?? Decoration.none,
    ),
    EditorView.atomicRanges.of((view) => view.state.field(blockDecoField)),
  ];
}
