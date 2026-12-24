// T15：点击行尾兜底的纯逻辑回归（node --test，无新增依赖）
import test from "node:test";
import assert from "node:assert/strict";
import { shouldSnapToLineEnd } from "../src/editor/lineEndClick.ts";

test("shouldSnapToLineEnd：点在行尾右侧但光标跑到别的行 → 收回", () => {
  assert.equal(shouldSnapToLineEnd(true, 6, 5, 420, 300), true);
});

test("shouldSnapToLineEnd：光标本来就在被点击行 → 不动", () => {
  assert.equal(shouldSnapToLineEnd(true, 5, 5, 420, 300), false);
});

test("shouldSnapToLineEnd：非空选区（拖选）→ 不动", () => {
  assert.equal(shouldSnapToLineEnd(false, 6, 5, 420, 300), false);
});

test("shouldSnapToLineEnd：x 没超过行末字符右边缘 → 不动", () => {
  assert.equal(shouldSnapToLineEnd(true, 6, 5, 299, 300), false);
  assert.equal(shouldSnapToLineEnd(true, 6, 5, 300, 300), false);
});

test("shouldSnapToLineEnd：拿不到行末坐标 → 不动", () => {
  assert.equal(shouldSnapToLineEnd(true, 6, 5, 420, null), false);
});
