// T13：块级插入（前后补空行）与表格解析回归。
// 关键场景来自 work/diag/table-diag.mjs / verify-fix.mjs：
// 空文档、段落中间、列表项后、引用块后、紧邻已有表格、已有表格下一行。
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { planBlockInsert, tableInsertPoint } from "../src/editor/blockInsert.ts";
import { hasTablePrefix, parseTableSource } from "../src/editor/tableSource.ts";
import { pickTableWidgetIndex } from "../src/editor/tableFocus.ts";

const TABLE = "| 列一 | 列二 |\n| --- | --- |\n|  |  |";

function insertBlock(doc, from, to = from, snippet = TABLE) {
  const p = planBlockInsert(doc, from, to);
  return doc.slice(0, p.from) + p.prefix + snippet + p.suffix + doc.slice(p.to);
}

test("planBlockInsert：空文档 / 文首", () => {
  assert.deepEqual(planBlockInsert("", 0, 0), { from: 0, to: 0, prefix: "", suffix: "\n" });
});

test("planBlockInsert：段落中间前后都要空行隔断", () => {
  const doc = "前半段文字后半段文字";
  assert.deepEqual(planBlockInsert(doc, 5, 5), { from: 5, to: 5, prefix: "\n\n", suffix: "\n\n" });
});

test("planBlockInsert：已有空行/单换行时只补缺的", () => {
  assert.equal(planBlockInsert("abc\n\n", 5, 5).prefix, "");
  assert.equal(planBlockInsert("abc\n", 4, 4).prefix, "\n");
  assert.equal(planBlockInsert("abc", 3, 3).prefix, "\n\n");
  assert.equal(planBlockInsert("abc\n\ndef", 3, 3).suffix, "");
  assert.equal(planBlockInsert("abc\ndef", 3, 3).suffix, "\n");
  assert.equal(planBlockInsert("abcdef", 3, 3).suffix, "\n\n");
});

test("planBlockInsert：纯空白行整行替换，避免留下缩进空行", () => {
  const doc = "abc\n   \ndef";
  const plan = planBlockInsert(doc, 6, 6);
  assert.equal(plan.from, 4);
  assert.equal(plan.to, 7);
  assert.equal(plan.prefix, "\n");
  assert.equal(plan.suffix, "\n");
});

test("tableInsertPoint：选区在表格内时钳到表末尾（R6 P1-1）", () => {
  const tables = [{ from: 10, to: 30 }];
  assert.equal(tableInsertPoint(15, 20, tables, 100), 30);
  assert.equal(tableInsertPoint(5, 15, tables, 100), 30); // 选区跨入表格
  assert.equal(tableInsertPoint(10, 10, tables, 100), null); // 光标在表首：插在表前
  assert.equal(tableInsertPoint(30, 30, tables, 100), null); // 光标在表尾：插在表后
  assert.equal(tableInsertPoint(5, 10, tables, 100), null); // 选区止于表首
  assert.equal(tableInsertPoint(15, 20, [{ from: 10, to: 500 }], 100), 100); // 夹到文档长度
});

test("pickTableWidgetIndex：新表未挂载时不提前聚焦旧表（R6 P1-2）", () => {
  assert.equal(pickTableWidgetIndex([0], 100), -1);
  assert.equal(pickTableWidgetIndex([0, 100], 100), 1);
  assert.equal(pickTableWidgetIndex([0, 97], 100), 1); // 门槛内（距离 3）
  assert.equal(pickTableWidgetIndex([0, 95], 100), -1); // 距离 5 超门槛
  assert.equal(pickTableWidgetIndex([], 100), -1);
});

// ── 真实 WASM 解析回归（src/wasm/pkg 未生成时跳过）───────────────
const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = join(here, "..", "src", "wasm", "pkg");
const hasWasm = existsSync(join(pkgDir, "md_core.js"));
let parseDocument = null;
if (hasWasm) {
  const wasm = await import(pathToFileURL(join(pkgDir, "md_core.js")).href);
  await wasm.default({ module_or_path: readFileSync(join(pkgDir, "md_core_bg.wasm")) });
  parseDocument = wasm.parseDocument;
}
const opts = { tables: true, math: true, footnotes: true, taskLists: true, strikethrough: true };
const skip = hasWasm ? false : "src/wasm/pkg 未生成（先跑 wasm:build）";

function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}

/** 复刻 buildBlockDecorations 的判定：每张表是否会被渲染成 TableEditWidget。 */
function tableWidgets(text) {
  const model = parseDocument(text, 1, opts);
  const starts = lineStarts(text);
  const idx = (pos) => {
    let n = 0;
    for (let i = 0; i < starts.length; i++) {
      if (starts[i] <= pos) n = i;
      else break;
    }
    return n;
  };
  const lineEnd = (n) => (n + 1 < starts.length ? starts[n + 1] - 1 : text.length);
  const created = model.blocks
    .filter((b) => b.kind === "table")
    .map((b) => {
      const f = idx(b.from);
      const l = idx(Math.max(b.to - 1, b.from));
      const texts = [];
      for (let n = f; n <= l; n++) texts.push(text.slice(starts[n], lineEnd(n)));
      return !hasTablePrefix(b.from, starts[f], texts);
    });
  return { model, created };
}

function check(doc, from) {
  const out = insertBlock(doc, from);
  const { model, created } = tableWidgets(out);
  return { out, model, created };
}

test("插入：空文档 → 1 张表且建出 widget", { skip }, () => {
  const { model, created } = check("", 0);
  assert.equal(model.tables.length, 1);
  assert.deepEqual(created, [true]);
});

test("插入：段落中间不吞后文，前后都是独立段落", { skip }, () => {
  const { out, model, created } = check("前半段文字后半段文字", 5);
  assert.equal(model.tables.length, 1);
  assert.deepEqual(created, [true]);
  assert.ok(!JSON.stringify(model.tables[0].rows).includes("后半段文字"));
  const paragraphs = model.blocks.filter((b) => b.kind === "paragraph").length;
  assert.equal(paragraphs, 2);
  assert.match(out, /前半段文字\n\n\| 列一/);
  assert.match(out, /\n\n后半段文字$/);
});

test("插入：列表项文字末尾后 → 独立表格（不再变裸竖线）", { skip }, () => {
  const doc = "- 列表项";
  const { model, created } = check(doc, doc.length);
  assert.equal(model.tables.length, 1);
  assert.deepEqual(created, [true]);
});

test("插入：列表项下一行 → 独立表格", { skip }, () => {
  const doc = "- 列表项\n";
  const { model, created } = check(doc, doc.length);
  assert.equal(model.tables.length, 1);
  assert.deepEqual(created, [true]);
});

test("插入：引用块末尾/下一行 → 独立表格（不再懒续行）", { skip }, () => {
  for (const doc of ["> 引用内容", "> 引用内容\n"]) {
    const { model, created } = check(doc, doc.length);
    assert.equal(model.tables.length, 1);
    assert.deepEqual(created, [true]);
  }
});

test("插入：紧邻已有表格 → 变成两张独立表（不吞进旧表）", { skip }, () => {
  const doc = "| A | B |\n| --- | --- |\n| 1 | 2 |";
  const { model, created } = check(doc, doc.length);
  assert.equal(model.tables.length, 2);
  assert.deepEqual(created, [true, true]);
  // 旧表最后一行不应包含新表头
  assert.ok(!JSON.stringify(model.tables[0].rows).includes("列一"));
});

test("插入：已有表格下一行 → 两张独立表", { skip }, () => {
  const doc = "| A | B |\n| --- | --- |\n| 1 | 2 |\n";
  const { model, created } = check(doc, doc.length);
  assert.equal(model.tables.length, 2);
  assert.deepEqual(created, [true, true]);
});

test("插入：选区在已有表格内部 → 钳到表末尾，原表不被劈坏（R6 P1-1）", { skip }, () => {
  const doc = "前言\n\n| A | B |\n| --- | --- |\n| 张 | 李 |\n\n后记";
  const m0 = parseDocument(doc, 1, opts);
  const t = m0.tables[0];
  const inside = doc.indexOf("张");
  assert.ok(inside > t.from && inside < t.to);
  const point = tableInsertPoint(inside, inside + 1, m0.tables, doc.length);
  assert.equal(point, t.to);
  const out = insertBlock(doc, point);
  const m1 = parseDocument(out, 1, opts);
  assert.equal(m1.tables.length, 2);
  assert.deepEqual(m1.tables[0].rows, [["张", "李"]]);
  // 后记仍是独立段落，没被吞进表格
  const tail = m1.blocks.find((b) => b.kind === "paragraph" && out.slice(b.from, b.to).includes("后记"));
  assert.ok(tail);
});

test("parseTableSource：超宽行（额外列）返回 null，回退源码（R8 #1）", { skip }, () => {
  const doc = "| A | B |\n| --- | --- |\n| x | y | KEEP |";
  const m = parseDocument(doc, 1, opts);
  const t = m.tables[0];
  assert.equal(t.alignments.length, 2);
  const source = doc.slice(t.from, t.to);
  assert.equal(parseTableSource(source, t.alignments.length), null);
});

test("parseTableSource：无竖线短行仍保留表头标记（R8 #2）", { skip }, () => {
  const doc = "| **A** | B |\n| --- | --- |\nsolo";
  const m = parseDocument(doc, 1, opts);
  const t = m.tables[0];
  const parsed = parseTableSource(doc.slice(t.from, t.to), t.alignments.length);
  assert.ok(parsed, "solo 行可以按单格切分，不应回退");
  assert.deepEqual(parsed.header, ["**A**", "B"]);
  assert.deepEqual(parsed.rows, [["solo"]]);
});

test("parseTableSource：链接地址等标记原样保留", { skip }, () => {
  const doc = "| [**A**](https://e/x) | B |\n| --- | --- |\n| y | z |";
  const m = parseDocument(doc, 1, opts);
  const t = m.tables[0];
  const parsed = parseTableSource(doc.slice(t.from, t.to), t.alignments.length);
  assert.ok(parsed);
  assert.equal(parsed.header[0], "[**A**](https://e/x)");
});

test("代码块：行内非空选区 → 闭合围栏，前后文保留（R6 P1-3）", { skip }, () => {
  const doc = "前缀文字foo后缀文字";
  const from = doc.indexOf("foo");
  const to = from + 3;
  const plan = planBlockInsert(doc, from, to);
  const snippet = "```\n" + doc.slice(from, to) + "\n```";
  const out =
    doc.slice(0, plan.from) + plan.prefix + snippet + plan.suffix + doc.slice(plan.to);
  assert.match(out, /^前缀文字\n\n```\nfoo\n```\n\n后缀文字$/);
  const m = parseDocument(out, 1, opts);
  const codes = m.blocks.filter((b) => b.kind === "codeBlock");
  assert.equal(codes.length, 1);
  assert.ok(
    m.blocks.some((b) => b.kind === "paragraph" && out.slice(b.from, b.to).includes("后缀文字")),
  );
});
