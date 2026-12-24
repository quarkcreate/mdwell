// T17：整表删除范围 + 全选删除的回归（node --test）
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EditorState } from "@codemirror/state";
import { deleteCharBackward } from "@codemirror/commands";
import { tableDeleteRange } from "../src/editor/tableSource.ts";

test("tableDeleteRange：保留表格末行换行给后文", () => {
  assert.deepEqual(tableDeleteRange("aa\nbb\ncc", 3, 6), { from: 3, to: 5 });
});

test("tableDeleteRange：CRLF 一并保留", () => {
  assert.deepEqual(tableDeleteRange("aa\r\nbb\r\ncc", 4, 8), { from: 4, to: 6 });
});

test("tableDeleteRange：无换行时原样、越界夹紧、from>to 归零", () => {
  assert.deepEqual(tableDeleteRange("aa\nbbcc", 3, 5), { from: 3, to: 5 });
  assert.deepEqual(tableDeleteRange("aa\nbb", 3, 99), { from: 3, to: 5 });
  assert.deepEqual(tableDeleteRange("aa\nbb", 5, 3), { from: 5, to: 5 });
});

test("全选整篇文档后删除：表格源码一并删除（CM 删除命令）", () => {
  const doc = "前言\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n后文";
  let state = EditorState.create({ doc, selection: { anchor: 0, head: doc.length } });
  const target = {
    get state() {
      return state;
    },
    dispatch(tr) {
      state = tr.state;
    },
  };
  deleteCharBackward(target);
  assert.equal(state.doc.length, 0);
});

// ── 真实 WASM 解析（src/wasm/pkg 未生成时跳过）───────────────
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

test("tableDeleteRange 删掉表格后，前后段落都保留", { skip }, () => {
  const doc = "前言\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n后文";
  const m0 = parseDocument(doc, 1, opts);
  const t = m0.tables[0];
  assert.ok(t);
  const target = tableDeleteRange(doc, t.from, t.to);
  const out = doc.slice(0, target.from) + doc.slice(target.to);
  const m1 = parseDocument(out, 1, opts);
  assert.equal(m1.tables.length, 0);
  const texts = m1.blocks
    .filter((b) => b.kind === "paragraph")
    .map((b) => out.slice(b.from, b.to));
  assert.ok(texts.some((s) => s.includes("前言")));
  assert.ok(texts.some((s) => s.includes("后文")));
});
