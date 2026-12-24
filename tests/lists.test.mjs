// T10：列表标记光标位置的纯逻辑回归（node --test，无新增依赖）
import test from "node:test";
import assert from "node:assert/strict";
import { listMarkerEnd } from "../src/editor/listMarker.ts";

test("listMarkerEnd：无序列表标记结束位置", () => {
  assert.equal(listMarkerEnd("- item"), 2);
  assert.equal(listMarkerEnd("* item"), 2);
  assert.equal(listMarkerEnd("+ item"), 2);
  assert.equal(listMarkerEnd("- "), 2); // 空列表项
  assert.equal(listMarkerEnd("  - nested"), 4);
  assert.equal(listMarkerEnd("    - deep"), 6);
});

test("listMarkerEnd：有序列表标记结束位置", () => {
  assert.equal(listMarkerEnd("1. item"), 3);
  assert.equal(listMarkerEnd("12) item"), 4);
  assert.equal(listMarkerEnd("  3. nested"), 5);
});

test("listMarkerEnd：任务列表包含 [ ]/[x] 与后续空格", () => {
  assert.equal(listMarkerEnd("- [ ] task"), 6);
  assert.equal(listMarkerEnd("- [x] done"), 6);
  assert.equal(listMarkerEnd("  - [ ] nested"), 8);
});

test("listMarkerEnd：非列表行返回 null", () => {
  assert.equal(listMarkerEnd("plain text"), null);
  assert.equal(listMarkerEnd("# heading"), null);
  assert.equal(listMarkerEnd("-item"), null); // 标记后必须有空白
  assert.equal(listMarkerEnd("-"), null);
  assert.equal(listMarkerEnd("1.2 version"), null);
  assert.equal(listMarkerEnd(""), null);
});
