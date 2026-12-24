// M-01/M-02 路径修复的纯逻辑回归（node --test，无新增依赖）
import test from "node:test";
import assert from "node:assert/strict";
import {
  detectSep,
  dirname,
  isAbsolutePath,
  joinPath,
  normalizeRelSeparators,
  resolveExportImagePath,
  resolveImageFilePath,
} from "../src/paths.ts";

test("isAbsolutePath 识别 POSIX / Windows 盘符 / UNC", () => {
  assert.equal(isAbsolutePath("/Users/foo/a.png"), true);
  assert.equal(isAbsolutePath("C:\\docs\\a.png"), true);
  assert.equal(isAbsolutePath("D:/docs/a.png"), true);
  assert.equal(isAbsolutePath("\\\\server\\share\\a.png"), true);
  assert.equal(isAbsolutePath("assets/a.png"), false);
  assert.equal(isAbsolutePath(".\\assets\\a.png"), false);
});

test("detectSep 按文档路径风格选择分隔符", () => {
  assert.equal(detectSep("/Users/foo/docs/a.md"), "/");
  assert.equal(detectSep("C:\\Users\\foo\\a.md"), "\\");
  assert.equal(detectSep("C:/Users/foo/a.md"), "/");
});

test("dirname 保留根目录", () => {
  assert.equal(dirname("/Users/foo/docs/a.md"), "/Users/foo/docs");
  assert.equal(dirname("/a.md"), "/");
  assert.equal(dirname("C:\\docs\\a.md"), "C:\\docs");
  assert.equal(dirname("a.md"), "");
});

test("joinPath 不拼反斜杠、兼容根目录与尾部分隔符", () => {
  assert.equal(joinPath("/Users/foo/docs", "note.md", "/"), "/Users/foo/docs/note.md");
  assert.equal(joinPath("/Users/foo/docs/", "note.md", "/"), "/Users/foo/docs/note.md");
  assert.equal(joinPath("/", "note.md", "/"), "/note.md");
  assert.equal(joinPath("C:\\docs", "note.md", "\\"), "C:\\docs\\note.md");
  assert.equal(joinPath("C:\\", "note.md", "\\"), "C:\\note.md");
  assert.equal(joinPath("", "note.md", "/"), "note.md");
});

test("normalizeRelSeparators 统一相对路径分隔符", () => {
  assert.equal(normalizeRelSeparators("assets\\img.png", "/"), "assets/img.png");
  assert.equal(normalizeRelSeparators("assets/img.png", "\\"), "assets\\img.png");
});

test("resolveImageFilePath：macOS 相对路径（M-01）", () => {
  assert.equal(
    resolveImageFilePath("assets/img-1.png", "/Users/foo/docs/a.md"),
    "/Users/foo/docs/assets/img-1.png",
  );
  // Windows 风格写出的相对路径在 macOS 上也要能找到
  assert.equal(
    resolveImageFilePath("assets\\img-1.png", "/Users/foo/docs/a.md"),
    "/Users/foo/docs/assets/img-1.png",
  );
});

test("resolveImageFilePath：POSIX 绝对路径不再二次拼接（M-01）", () => {
  assert.equal(
    resolveImageFilePath("/Users/foo/a.png", "/Users/foo/docs/a.md"),
    "/Users/foo/a.png",
  );
});

test("resolveImageFilePath：文档在根目录时不产生 \\a.png（M-01）", () => {
  assert.equal(resolveImageFilePath("a.png", "/a.md"), "/a.png");
});

test("resolveExportImagePath：导出 PDF 时把本地图片解析为绝对路径（T12）", () => {
  assert.equal(
    resolveExportImagePath("assets/img%201.png", "/Users/foo/docs/a.md"),
    "/Users/foo/docs/assets/img 1.png",
  );
  assert.equal(resolveExportImagePath("/Users/foo/a.png", "/Users/foo/docs/a.md"), "/Users/foo/a.png");
  // 远程/内嵌/无文档路径不处理
  assert.equal(resolveExportImagePath("https://x/y.png", "/Users/foo/a.md"), null);
  assert.equal(resolveExportImagePath("data:image/png;base64,AAAA", "/Users/foo/a.md"), null);
  assert.equal(resolveExportImagePath("blob:http://x/1", "/Users/foo/a.md"), null);
  assert.equal(resolveExportImagePath("file:///Users/foo/a.png", "/Users/foo/a.md"), null);
  assert.equal(resolveExportImagePath("assets/a.png", null), null);
});

test("resolveImageFilePath：Windows 路径保持不变", () => {
  assert.equal(
    resolveImageFilePath("assets/img.png", "C:\\Users\\foo\\docs\\a.md"),
    "C:\\Users\\foo\\docs\\assets\\img.png",
  );
  assert.equal(resolveImageFilePath("D:\\pics\\x.png", "C:\\docs\\a.md"), "D:\\pics\\x.png");
});
