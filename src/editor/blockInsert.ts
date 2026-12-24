// 块级插入（表格/代码块/公式/分割线）的前后空行规划。
// 纯函数、不依赖 DOM/CodeMirror，便于 node:test 直接单测。

export interface BlockInsertPlan {
  from: number;
  to: number;
  prefix: string;
  suffix: string;
}

/**
 * 计算块级片段插入的替换范围与前后换行。
 * 规则见 work/R5-table.md：前面不足空行会被当成列表项/引用的懒续行，
 * 后面不足空行会吞并后文或粘进已有表格。
 */
export function planBlockInsert(docText: string, from: number, to: number): BlockInsertPlan {
  let start = from;
  let end = to;
  // 光标在纯空白行时整行替换，避免留下带缩进的空行
  if (start === end) {
    const lineStart = docText.lastIndexOf("\n", start - 1) + 1;
    const nl = docText.indexOf("\n", start);
    const lineEnd = nl < 0 ? docText.length : nl;
    const lineText = docText.slice(lineStart, lineEnd);
    if (lineText.length > 0 && lineText.trim() === "") {
      start = lineStart;
      end = lineEnd;
    }
  }

  const before = docText.slice(0, start);
  const after = docText.slice(end);
  const prefix =
    before.length === 0 ? "" : before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const suffix =
    after.length === 0
      ? "\n"
      : after.startsWith("\n\n")
        ? ""
        : after.startsWith("\n")
          ? "\n"
          : "\n\n";

  return { from: start, to: end, prefix, suffix };
}

export interface TableRangeLike {
  from: number;
  to: number;
}

/**
 * 选区与某张表格源码区间相交时，返回夹到该表末尾的插入点；
 * 否则返回 null（保持原选区）。避免块级插入从表格中间劈开原表。
 * 注意边界：光标正好在表首/表尾不算相交。
 */
export function tableInsertPoint(
  from: number,
  to: number,
  tables: readonly TableRangeLike[],
  docLength: number,
): number | null {
  const hit = tables.find((t) => t.from < t.to && from < t.to && to > t.from);
  return hit ? Math.min(hit.to, docLength) : null;
}
