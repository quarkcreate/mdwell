// R8 #10：导出 HTML 的 URL 安全判定
import test from "node:test";
import assert from "node:assert/strict";
import { isUnsafeExportUrl } from "../src/export/sanitize.ts";

test("isUnsafeExportUrl：拦截 javascript: 与 data:text/html", () => {
  assert.equal(isUnsafeExportUrl("javascript:alert(1)"), true);
  assert.equal(isUnsafeExportUrl("JaVaScRiPt:alert(1)"), true);
  assert.equal(isUnsafeExportUrl("  java\nscript:alert(1)"), true);
  assert.equal(isUnsafeExportUrl("data:text/html,<script>1</script>"), true);
  assert.equal(isUnsafeExportUrl("DATA:text/html;base64,AAA"), true);
});

test("isUnsafeExportUrl：普通链接/图片协议保留", () => {
  assert.equal(isUnsafeExportUrl("https://example.com/a"), false);
  assert.equal(isUnsafeExportUrl("http://example.com/a"), false);
  assert.equal(isUnsafeExportUrl("mailto:a@example.com"), false);
  assert.equal(isUnsafeExportUrl("#anchor"), false);
  assert.equal(isUnsafeExportUrl("./a.png"), false);
  assert.equal(isUnsafeExportUrl("data:image/png;base64,AAAA"), false);
  assert.equal(isUnsafeExportUrl("asset://localhost/a.png"), false);
});
