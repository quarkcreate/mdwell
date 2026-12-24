// 数据安全修复的纯逻辑回归（node --test，无新增依赖）
// 覆盖 D-01/D-03 依赖的表格回写区间与源码生成。
import test from "node:test";
import assert from "node:assert/strict";
import {
  alignmentMarker,
  buildTableSource,
  escapeTableCell,
  hasTablePrefix,
  isQuotedTableLine,
  pickTableRange,
} from "../src/editor/tableSource.ts";

test("buildTableSource 生成标准 GFM 表格（含对齐）", () => {
  const src = buildTableSource(
    [
      ["姓名", "年龄"],
      ["张三", "20"],
    ],
    ["left", "center"],
  );
  assert.equal(src, "| 姓名 | 年龄 |\n| :--- | :---: |\n| 张三 | 20 |");
});

test("buildTableSource 对无外框竖线的表格也补全首尾竖线（D-03）", () => {
  const src = buildTableSource(
    [
      ["A", "B"],
      ["1", "2"],
    ],
    ["none", "none"],
  );
  assert.equal(src, "| A | B |\n| --- | --- |\n| 1 | 2 |");
  // 每行都以 | 开头结尾，回写后仍是合法表格
  for (const line of src.split("\n")) {
    assert.ok(line.startsWith("| ") && line.endsWith(" |"));
  }
});

test("buildTableSource 转义竖线、保留已有转义、压缩换行", () => {
  assert.equal(escapeTableCell("a|b"), "a\\|b");
  assert.equal(escapeTableCell("a\\|b"), "a\\|b");
  assert.equal(escapeTableCell("a\nb"), "a b");
  const src = buildTableSource([["x|y"], ["line1\nline2"]], ["none"]);
  assert.equal(src, "| x\\|y |\n| --- |\n| line1 line2 |");
});

test("buildTableSource 按列数补齐/截断行", () => {
  const src = buildTableSource([["a"], ["1", "2", "3"]], ["none", "none"]);
  assert.equal(src, "| a |  |\n| --- | --- |\n| 1 | 2 |");
});

test("alignmentMarker 映射", () => {
  assert.equal(alignmentMarker("left"), ":---");
  assert.equal(alignmentMarker("center"), ":---:");
  assert.equal(alignmentMarker("right"), "---:");
  assert.equal(alignmentMarker("none"), "---");
  assert.equal(alignmentMarker("weird"), "---");
});

test("isQuotedTableLine 识别引用块表格（D-03）", () => {
  assert.equal(isQuotedTableLine("> | A | B |"), true);
  assert.equal(isQuotedTableLine(">| A |"), true);
  assert.equal(isQuotedTableLine("   > | A |"), true);
  assert.equal(isQuotedTableLine("    > | A |"), false); // 4 空格是缩进代码
  assert.equal(isQuotedTableLine("| A | B |"), false);
  assert.equal(isQuotedTableLine("A | B"), false);
});

test("hasTablePrefix：普通顶层表格不跳过", () => {
  assert.equal(
    hasTablePrefix(0, 0, ["| A | B |", "| --- | --- |", "| 1 | 2 |"]),
    false,
  );
});

test("hasTablePrefix：列表标记/缩进/引用/嵌套列表表格一律跳过（P0-3）", () => {
  const normal = ["| A | B |", "| --- | --- |"];
  // 列表标记同行：block 起点在行内
  assert.equal(hasTablePrefix(2, 0, ["- | A | B |", "  | --- | --- |"]), true);
  // 顶层缩进
  assert.equal(hasTablePrefix(2, 0, normal), true);
  // 引用块（首行 >）
  assert.equal(hasTablePrefix(0, 0, ["> | A | B |", "> | --- | --- |"]), true);
  // 嵌套列表内表格：起点前有 4 空格缩进
  assert.equal(hasTablePrefix(23, 19, ["    | A | B |", "    | --- | --- |"]), true);
  // 任意一行带前缀也跳过
  assert.equal(hasTablePrefix(0, 0, ["| A | B |", "  | --- | --- |"]), true);
});

test("pickTableRange 优先按当前位置命中表格区间", () => {
  const tables = [
    { index: 0, from: 10, to: 30 },
    { index: 1, from: 40, to: 70 },
  ];
  assert.deepEqual(pickTableRange(tables, 10, 1, 100), { from: 10, to: 30 });
  assert.deepEqual(pickTableRange(tables, 29, 0, 100), { from: 10, to: 30 });
  // 位置不命中时按 tableIndex 兜底
  assert.deepEqual(pickTableRange(tables, 5, 1, 100), { from: 40, to: 70 });
});

test("pickTableRange 位置为 null / 无模型时返回 null", () => {
  const tables = [{ index: 0, from: 10, to: 30 }];
  assert.deepEqual(pickTableRange(tables, null, 0, 100), { from: 10, to: 30 });
  assert.equal(pickTableRange(tables, null, 9, 100), null);
  assert.equal(pickTableRange([], 15, 0, 100), null);
});

test("pickTableRange 把越界区间夹到文档范围（D-01 防越界）", () => {
  const tables = [{ index: 0, from: 10, to: 30 }];
  assert.deepEqual(pickTableRange(tables, null, 0, 20), { from: 10, to: 20 });
  assert.deepEqual(pickTableRange(tables, null, 0, 5), { from: 5, to: 5 });
});
