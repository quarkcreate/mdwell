// 列表标记的纯函数：与 DOM/CodeMirror 无关，便于 node:test 单测。

/** 无序/有序列表标记（含缩进、任务框与标记后的空白）。 */
export const LIST_PREFIX_RE = /^(\s*)(?:[-*+]|\d+[.)])(?:\s+\[[ xX]\])?\s+/;

/**
 * 行首列表标记结束位置（相对行首的 UTF-16 偏移）；不是列表行返回 null。
 * 返回的是「光标应落在的位置」：有序列表在 "1. " 之后，任务列表在 "- [ ] " 之后。
 */
export function listMarkerEnd(lineText: string): number | null {
  const m = LIST_PREFIX_RE.exec(lineText);
  return m ? m[0].length : null;
}
