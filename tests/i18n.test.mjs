// T24：i18n 框架回归（locale 一致性、回退、复数、语言匹配、静态 key 覆盖）
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zhCN } from "../src/i18n/locales/zh-CN.ts";
import { en } from "../src/i18n/locales/en.ts";
import { matchLanguage, pickLanguage, setLang, t } from "../src/i18n/index.ts";
import { errorText, warningText } from "../src/i18n/messages.ts";

const valuesOf = (v) => (typeof v === "string" ? [v] : [v.one, v.other]);
const placeholders = (v) =>
  new Set(valuesOf(v).flatMap((s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1])));

test("zh-CN 与 en 的 key 集合完全一致", () => {
  assert.deepEqual(Object.keys(zhCN).sort(), Object.keys(en).sort());
});

test("两套文案都非空，且占位符一致", () => {
  for (const key of Object.keys(zhCN)) {
    for (const s of valuesOf(zhCN[key])) assert.ok(s.length > 0, `zh ${key} 为空`);
    for (const s of valuesOf(en[key])) assert.ok(s.length > 0, `en ${key} 为空`);
    assert.deepEqual(placeholders(zhCN[key]), placeholders(en[key]), `占位符不一致：${key}`);
  }
});

test("t() 缺 key 回退 en，再回退 key 本身", () => {
  setLang("zh-CN");
  const backup = zhCN["common.untitled"];
  try {
    delete zhCN["common.untitled"];
    assert.equal(t("common.untitled"), en["common.untitled"]);
    assert.equal(t("no.such.key"), "no.such.key");
  } finally {
    zhCN["common.untitled"] = backup;
  }
});

test("占位符替换与简单复数（Intl.PluralRules）", () => {
  setLang("en");
  assert.equal(t("common.itemCount", { count: 1 }), "1 item");
  assert.equal(t("common.itemCount", { count: 3 }), "3 items");
  setLang("zh-CN");
  assert.equal(t("common.itemCount", { count: 3 }), "3 项");
  assert.equal(t("dialogs.closeTabMessage", { name: "a.md" }), "「a.md」有未保存的修改，关闭前要保存吗？");
});

test("语言匹配：zh-Hans/zh-CN→zh-CN，zh-TW/zh-Hant→zh-TW，其它→en", () => {
  assert.equal(matchLanguage("zh-Hans"), "zh-CN");
  assert.equal(matchLanguage("zh-CN"), "zh-CN");
  assert.equal(matchLanguage("zh_CN"), "zh-CN");
  assert.equal(matchLanguage("zh-SG"), "zh-CN");
  assert.equal(matchLanguage("zh-TW"), "zh-TW");
  assert.equal(matchLanguage("zh-Hant"), "zh-TW");
  assert.equal(matchLanguage("en-US"), "en");
  assert.equal(matchLanguage("fr-FR"), "en");
  assert.equal(matchLanguage(""), "en");
});

test("pickLanguage：按系统语言列表挑首个可用语言，zh-TW 现阶段回退 en", () => {
  assert.equal(pickLanguage(["zh-Hans-CN", "en-US"]), "zh-CN");
  assert.equal(pickLanguage(["en-GB", "zh-CN"]), "en");
  assert.equal(pickLanguage(["zh-TW", "en"]), "en");
  assert.equal(pickLanguage(["fr-FR"]), "en");
  assert.equal(pickLanguage([]), "en");
});

test("errorText / warningText 按当前语言渲染 code", () => {
  setLang("en");
  assert.equal(
    errorText({ kind: "unencodable", code: "unencodable", params: { encoding: "GB18030" } }),
    en["error.unencodable"].replace("{encoding}", "GB18030"),
  );
  assert.equal(warningText({ code: "mixedEol", params: {} }), en["warning.mixedEol"]);
  setLang("zh-CN");
  assert.equal(errorText({ kind: "conflict", code: "conflict", params: {} }), zhCN["error.conflict"]);
});

test("后端错误/警告 code 都有对应文案", () => {
  const errorCodes = [
    "io", "badPath", "unencodable", "emptyOverwrite", "conflict", "tooLarge",
    "binaryFile", "symlinkUnresolved", "assetScope", "base64Decode",
    "unknownEncoding", "noMainWindow", "printFailed", "saveTestFailure",
  ];
  for (const code of errorCodes) assert.ok(`error.${code}` in zhCN, `缺 error.${code}`);
  const warningCodes = [
    "utf8BomInvalid", "utf16DecodeErrors", "forcedDecodeErrors", "autoDecodeErrors",
    "nonUtf8Opened", "mixedEol", "lossyContent",
  ];
  for (const code of warningCodes) assert.ok(`warning.${code}` in zhCN, `缺 warning.${code}`);
});

test("源码中静态 t()/tr() key 都存在于 zh-CN 文案", () => {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "locales" && e.name !== "node_modules") walk(p);
      } else if (/\.ts$/.test(e.name)) files.push(p);
    }
  };
  walk(path.join(root, "src"));
  const missing = [];
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    for (const m of src.matchAll(/(?<![A-Za-z0-9_.])(?:t|tr)\("([A-Za-z][A-Za-z0-9_.]*)"/g)) {
      if (!(m[1] in zhCN)) missing.push(`${path.relative(root, f)}: ${m[1]}`);
    }
  }
  assert.deepEqual(missing, []);
});
