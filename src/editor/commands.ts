// 编辑命令：格式包裹、标题/引用/列表、代码块/表格/公式/分割线、链接
import type { EditorView } from "@codemirror/view";
import { redo, selectAll, undo } from "@codemirror/commands";
import { openSearchPanel } from "@codemirror/search";
import { LIST_PREFIX_RE, listMarkerEnd } from "./listMarker";
import { planBlockInsert } from "./blockInsert";
import { buildTableSnippet } from "./tableSource";
import { t as tr } from "../i18n";

export { redo, selectAll, undo };

interface TextChange {
  from: number;
  to: number;
  insert: string;
}

function applyLineChanges(
  view: EditorView,
  from: number,
  to: number,
  fn: (lineFrom: number, text: string) => TextChange | null,
): void {
  const state = view.state;
  const first = state.doc.lineAt(from).number;
  const last = state.doc.lineAt(to).number;
  const changes: TextChange[] = [];
  for (let n = first; n <= last; n++) {
    const line = state.doc.line(n);
    const change = fn(line.from, line.text);
    if (change) changes.push(change);
  }
  if (changes.length > 0) view.dispatch({ changes });
  view.focus();
}

/** 用成对标记包裹选中文本；若选区已恰好被包裹则解除。 */
export function wrapSelection(view: EditorView, before: string, after: string): void {
  const state = view.state;
  const { from, to } = state.selection.main;
  const selected = state.sliceDoc(from, to);
  const outerStart = from - before.length;
  const outerEnd = to + after.length;
  const wrapped =
    outerStart >= 0 &&
    outerEnd <= state.doc.length &&
    state.sliceDoc(outerStart, from) === before &&
    state.sliceDoc(to, outerEnd) === after;

  if (wrapped) {
    view.dispatch({
      changes: [
        { from: outerStart, to: from, insert: "" },
        { from: to, to: outerEnd, insert: "" },
      ],
      selection: { anchor: outerStart, head: outerStart + selected.length },
    });
  } else {
    const insert = before + selected + after;
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + before.length, head: from + before.length + selected.length },
    });
  }
  view.focus();
}

/** 设置当前（或选中）行标题级别；level=0 取消标题。 */
export function setHeading(view: EditorView, level: number): void {
  const sel = view.state.selection.main;
  const prefix = level > 0 ? "#".repeat(level) + " " : "";
  applyLineChanges(view, sel.from, sel.to, (lineFrom, text) => {
    const m = /^(#{1,6})\s+/.exec(text);
    return { from: lineFrom, to: lineFrom + (m ? m[0].length : 0), insert: prefix };
  });
}

/** 逐行切换引用。 */
export function toggleQuote(view: EditorView): void {
  const sel = view.state.selection.main;
  applyLineChanges(view, sel.from, sel.to, (lineFrom, text) => {
    const m = /^>\s?/.exec(text);
    if (m) return { from: lineFrom, to: lineFrom + m[0].length, insert: "" };
    return { from: lineFrom, to: lineFrom, insert: "> " };
  });
}

/** 逐行切换列表类型（- / 1. / - [ ]）。 */
export function toggleList(view: EditorView, marker: "-" | "1." | "- [ ]"): void {
  const sel = view.state.selection.main;
  const targetRe =
    marker === "1."
      ? /^\s*\d+[.)]\s+/
      : marker === "- [ ]"
        ? /^\s*-\s+\[[ xX]\]\s+/
        : /^\s*[-*+]\s+/;
  applyLineChanges(view, sel.from, sel.to, (lineFrom, text) => {
    const any = LIST_PREFIX_RE.exec(text);
    if (targetRe.test(text) && any) {
      return { from: lineFrom, to: lineFrom + any[0].length, insert: any[1] };
    }
    if (any) {
      return { from: lineFrom, to: lineFrom + any[0].length, insert: any[1] + marker + " " };
    }
    return { from: lineFrom, to: lineFrom, insert: marker + " " };
  });
  if (sel.empty) {
    // applyLineChanges 不显式给 selection，CM 用 assoc -1 映射：光标正好在行首时
    // 会落在新标记之前（输入变成「文字-」）。这里把它移到标记之后。
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    const end = listMarkerEnd(line.text);
    if (end != null && head < line.from + end) {
      view.dispatch({ selection: { anchor: line.from + end } });
    }
  }
}

/** 在光标处插入片段（替换选区），并定位光标。 */
export function insertSnippet(
  view: EditorView,
  snippet: string,
  cursorOffset = snippet.length,
): void {
  const state = view.state;
  const { from, to } = state.selection.main;
  const line = state.doc.lineAt(from);
  const prefix = from === line.from ? "" : "\n";
  const next = state.doc.sliceString(to, Math.min(state.doc.length, to + 1));
  const suffix = next === "" || next === "\n" ? "" : "\n";
  view.dispatch({
    changes: { from, to, insert: prefix + snippet + suffix },
    selection: { anchor: from + prefix.length + cursorOffset },
  });
  view.focus();
}

/** 块级插入钩子：由 livePreview 注入（避免 commands ↔ livePreview 循环依赖）。 */
let blockInsertHooks: {
  flush?: () => void;
  anchor?: (view: EditorView) => number | null;
} = {};

export function setBlockInsertHooks(hooks: {
  flush?: () => void;
  anchor?: (view: EditorView) => number | null;
}): void {
  blockInsertHooks = hooks;
}

/**
 * 块级插入：前后补足空行，避免表格/代码块/公式被当成前文的懒续行或被旧表格吞并。
 * 选区落在已有表格内部（或最近编辑过某张表）时，插入点钳到该表末尾，避免劈坏原表。
 * 返回片段（不含前后补白）在文档中的起始位置，供调用方聚焦刚插入的块。
 */
export function insertBlockSnippet(
  view: EditorView,
  snippet: string,
  cursorOffset = snippet.length,
): number {
  // 表格单元格里的未回写内容先落盘，随后读到的文档/模型才是最新的
  blockInsertHooks.flush?.();
  const state = view.state;
  const sel = state.selection.main;
  let from = sel.from;
  let to = sel.to;
  const anchor = blockInsertHooks.anchor?.(view);
  if (anchor != null) {
    from = to = Math.min(anchor, state.doc.length);
  }
  const plan = planBlockInsert(state.doc.toString(), from, to);
  view.dispatch({
    changes: { from: plan.from, to: plan.to, insert: plan.prefix + snippet + plan.suffix },
    selection: { anchor: plan.from + plan.prefix.length + cursorOffset },
  });
  view.focus();
  return plan.from + plan.prefix.length;
}

export function insertTable(view: EditorView): number {
  return insertBlockSnippet(
    view,
    buildTableSnippet(2, 2, (i) => tr(`table.col${i + 1}`)),
  );
}

export function insertCodeBlock(view: EditorView): void {
  const sel = view.state.selection.main;
  if (!sel.empty) {
    // 非空选区也要按块级插入处理：否则围栏紧贴行内文字，未闭合会吞掉后文
    const inner = view.state.sliceDoc(sel.from, sel.to);
    insertBlockSnippet(view, "```\n" + inner + "\n```", 4);
    return;
  }
  insertBlockSnippet(view, "```\n\n```", 4);
}

export function insertMathBlock(view: EditorView): void {
  insertBlockSnippet(view, "$$\n\n$$", 3);
}

export function insertHr(view: EditorView): void {
  insertBlockSnippet(view, "---");
}

/** 插入链接：有选区用选中文字，选中 url 占位符方便直接替换。 */
export function insertLink(view: EditorView): void {
  const state = view.state;
  const { from, to } = state.selection.main;
  const text = state.sliceDoc(from, to) || tr("editor.linkText");
  const url = "url";
  const insert = `[${text}](${url})`;
  const urlPos = from + 1 + text.length + 2;
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: urlPos, head: urlPos + url.length },
  });
  view.focus();
}

export function openFind(view: EditorView): void {
  openSearchPanel(view);
  view.focus();
}
