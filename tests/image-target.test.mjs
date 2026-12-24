// R8 #8：异步图片写入完成后的目标校验
import test from "node:test";
import assert from "node:assert/strict";
import { canInsertImageNow } from "../src/editor/imageTarget.ts";

test("canInsertImageNow：同一标签同一路径才允许插入", () => {
  assert.equal(canInsertImageNow(2, "/a/x.md", 2, "/a/x.md"), true);
});

test("canInsertImageNow：切换标签 / 路径变化 / 关闭后中止", () => {
  assert.equal(canInsertImageNow(2, "/a/x.md", 3, "/a/x.md"), false);
  assert.equal(canInsertImageNow(2, "/a/x.md", 2, "/a/y.md"), false);
  assert.equal(canInsertImageNow(2, "/a/x.md", 2, null), false);
});
