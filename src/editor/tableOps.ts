// 表格行列增删的可用性规则（纯函数，便于 node:test 单测）。

/** 表头行不能删；只剩表头（<=1 行）时删行禁用。 */
export function canDeleteRow(rowIndex: number, totalRows: number): boolean {
  return rowIndex >= 1 && totalRows > 2;
}

/** 仅剩 1 列时不能删列。 */
export function canDeleteCol(totalCols: number): boolean {
  return totalCols > 1;
}

/** 表头行上方不能再插入数据行（插入会落在表头下方）。 */
export function canInsertRowAbove(rowIndex: number): boolean {
  return rowIndex >= 1;
}

/**
 * CM 选区变化、且焦点已不在表格 widget 内时，应清掉「刚交互表格」的插入锚点，
 * 避免 keyboard 离开表格后仍把块级插入定位到旧表末尾。
 */
export function shouldClearTableAnchor(
  selectionChanged: boolean,
  activeInsideTable: boolean,
): boolean {
  return selectionChanged && !activeInsideTable;
}

export interface TableOpsAvailability {
  insertRowAbove: boolean;
  insertRowBelow: boolean;
  deleteRow: boolean;
  insertColLeft: boolean;
  insertColRight: boolean;
  deleteCol: boolean;
}

/** 右上角菜单与右键菜单共用同一组行列操作可用性判断。 */
export function tableOpsAvailability(
  rowIndex: number,
  totalRows: number,
  totalCols: number,
): TableOpsAvailability {
  return {
    insertRowAbove: canInsertRowAbove(rowIndex),
    insertRowBelow: true,
    deleteRow: canDeleteRow(rowIndex, totalRows),
    insertColLeft: true,
    insertColRight: true,
    deleteCol: canDeleteCol(totalCols),
  };
}

/**
 * 第二次 ⌘A 时核对原生选区是否仍覆盖整格文字；
 * 空单元格的原生选区是 collapsed，也算合法。
 */
export function cellSelectionCovers(
  selectedText: string,
  cellText: string,
  collapsed: boolean,
  inside: boolean,
): boolean {
  if (!inside) return false;
  return collapsed ? cellText === "" : selectedText === cellText;
}
