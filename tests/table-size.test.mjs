// T16：插入表格行列数生成与行列增删规则（node --test，无新增依赖）
import test from "node:test";
import assert from "node:assert/strict";
import { buildTableSnippet, clampTableSize } from "../src/editor/tableSource.ts";
import {
  canDeleteCol,
  canDeleteRow,
  canInsertRowAbove,
  cellSelectionCovers,
  shouldClearTableAnchor,
  tableOpsAvailability,
} from "../src/editor/tableOps.ts";

test("buildTableSnippet：默认 2 列 × 2 行（含表头）与旧行为一致", () => {
  assert.equal(
    buildTableSnippet(2, 2),
    "| Column 1 | Column 2 |\n| --- | --- |\n|  |  |",
  );
});

test("buildTableSnippet：按行列数生成表头、对齐行与空数据行", () => {
  const src = buildTableSnippet(3, 3);
  assert.equal(
    src,
    "| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |",
  );
});

test("buildTableSnippet：1 列边界", () => {
  assert.equal(buildTableSnippet(1, 2), "| Column 1 |\n| --- |\n|  |");
});

test("buildTableSnippet：列数上限 10 时表头命名不重复", () => {
  const header = buildTableSnippet(10, 2).split("\n")[0];
  const cells = header.split("|").map((s) => s.trim()).filter(Boolean);
  assert.equal(cells.length, 10);
  assert.equal(new Set(cells).size, 10);
  assert.equal(cells[9], "Column 10");
});

test("clampTableSize：边界与默认值", () => {
  assert.deepEqual(clampTableSize(0, 0), { cols: 1, rows: 2 });
  assert.deepEqual(clampTableSize(99, 99), { cols: 10, rows: 30 });
  assert.deepEqual(clampTableSize(-5, 1), { cols: 1, rows: 2 });
  assert.deepEqual(clampTableSize(Number.NaN, Number.NaN), { cols: 2, rows: 2 });
  assert.deepEqual(clampTableSize(2.4, 4.6), { cols: 2, rows: 5 });
});

test("行增删规则：表头不能删、仅剩表头时删行禁用", () => {
  assert.equal(canDeleteRow(0, 5), false); // 表头
  assert.equal(canDeleteRow(1, 2), false); // 删除后只剩表头
  assert.equal(canDeleteRow(1, 3), true);
  assert.equal(canDeleteRow(2, 5), true);
});

test("列增删规则：仅剩 1 列不能删", () => {
  assert.equal(canDeleteCol(1), false);
  assert.equal(canDeleteCol(2), true);
  assert.equal(canDeleteCol(10), true);
});

test("插入行规则：表头行上方不可插入", () => {
  assert.equal(canInsertRowAbove(0), false);
  assert.equal(canInsertRowAbove(1), true);
});

test("两个菜单共用同一组行列操作可用性（R8 #11）", () => {
  // 表头行、仅一行数据的表
  assert.deepEqual(tableOpsAvailability(0, 2, 2), {
    insertRowAbove: false,
    insertRowBelow: true,
    deleteRow: false,
    insertColLeft: true,
    insertColRight: true,
    deleteCol: true,
  });
  // 数据行、仅剩 1 列
  assert.deepEqual(tableOpsAvailability(1, 3, 1), {
    insertRowAbove: true,
    insertRowBelow: true,
    deleteRow: true,
    insertColLeft: true,
    insertColRight: true,
    deleteCol: false,
  });
});

test("第二次 ⌘A 的选区核对（R8 #12）", () => {
  assert.equal(cellSelectionCovers("abc", "abc", false, true), true);
  assert.equal(cellSelectionCovers("ab", "abc", false, true), false); // 移动后不再覆盖
  assert.equal(cellSelectionCovers("abc", "abc", false, false), false); // 选区在格内
  assert.equal(cellSelectionCovers("", "", true, true), true); // 空格子
  assert.equal(cellSelectionCovers("", "abc", true, true), false);
});

test("表格插入锚点：选区移出表格后应清除", () => {
  assert.equal(shouldClearTableAnchor(true, false), true); // 键盘移到正文
  assert.equal(shouldClearTableAnchor(true, true), false); // 仍在表格内
  assert.equal(shouldClearTableAnchor(false, false), false); // 仅文档变化
});
