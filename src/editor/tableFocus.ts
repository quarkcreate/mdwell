import type { EditorView } from "@codemirror/view";

/**
 * 选出离插入位置最近、且在距离门槛内的表格 widget 下标；没有返回 -1。
 * 门槛用于避免新表还没挂载时提前聚焦旧表并终止重试。
 */
export function pickTableWidgetIndex(
  positions: readonly number[],
  tablePos: number,
  maxDistance = 4,
): number {
  let best = -1;
  let bestDist = maxDistance + 1;
  positions.forEach((pos, i) => {
    const d = Math.abs(pos - tablePos);
    if (d <= maxDistance && d < bestDist) {
      best = i;
      bestDist = d;
    }
  });
  return best;
}

/**
 * 等表格 widget 渲染后，聚焦“离插入位置最近”的那张表的首格。
 * 不能直接 querySelector 第一张表：文档里已有表格时会把光标拽回全文第一张。
 */
export function focusTableWidgetSoon(view: EditorView, tablePos: number): void {
  let tries = 10;
  const tick = () => {
    const widgets = Array.from(
      view.contentDOM.querySelectorAll<HTMLElement>(".cm-md-table-edit"),
    );
    const positions: number[] = [];
    const els: HTMLElement[] = [];
    for (const w of widgets) {
      try {
        const pos = view.posAtDOM(w);
        positions.push(pos);
        els.push(w);
      } catch {
        /* 忽略无法定位的 widget */
      }
    }
    const idx = pickTableWidgetIndex(positions, tablePos);
    const cell = idx >= 0 ? els[idx]?.querySelector<HTMLElement>(".cm-md-cell") : null;
    if (cell) {
      cell.focus();
      return;
    }
    tries -= 1;
    if (tries > 0) window.setTimeout(tick, 60);
  };
  window.setTimeout(tick, 60);
}
