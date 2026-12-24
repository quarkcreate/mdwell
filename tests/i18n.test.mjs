// T25：i18n 回归（10 种 locale 一致性、占位符、未翻译检查、复数、语言匹配、静态 key 覆盖）
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zhCN } from "../src/i18n/locales/zh-CN.ts";
import { en } from "../src/i18n/locales/en.ts";
import { zhTW } from "../src/i18n/locales/zh-TW.ts";
import { ja } from "../src/i18n/locales/ja.ts";
import { ko } from "../src/i18n/locales/ko.ts";
import { es } from "../src/i18n/locales/es.ts";
import { fr } from "../src/i18n/locales/fr.ts";
import { de } from "../src/i18n/locales/de.ts";
import { ptBR } from "../src/i18n/locales/pt-BR.ts";
import { ru } from "../src/i18n/locales/ru.ts";
import {
  LANG_META,
  SUPPORTED_LANGS,
  matchLanguage,
  pickLanguage,
  setLang,
  t,
} from "../src/i18n/index.ts";
import { errorText, warningText } from "../src/i18n/messages.ts";
import { fontStackFor } from "../src/fonts.ts";

const LOCALES = { "zh-CN": zhCN, "zh-TW": zhTW, en, ja, ko, es, fr, de, "pt-BR": ptBR, ru };
const LANGS = Object.keys(LOCALES);

const valuesOf = (v) => (typeof v === "string" ? [v] : Object.values(v));
const placeholders = (v) =>
  new Set(valuesOf(v).flatMap((s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1])));

test("10 种 locale 的 key 集合都与 en 完全一致", () => {
  for (const lang of LANGS) {
    assert.deepEqual(Object.keys(LOCALES[lang]).sort(), Object.keys(en).sort(), `${lang} key 不一致`);
  }
});

test("所有文案非空，且占位符与 en 一致", () => {
  for (const lang of LANGS) {
    for (const key of Object.keys(en)) {
      for (const s of valuesOf(LOCALES[lang][key])) {
        assert.ok(s.trim().length > 0, `${lang} ${key} 为空`);
      }
      assert.deepEqual(placeholders(LOCALES[lang][key]), placeholders(en[key]), `${lang} 占位符不一致：${key}`);
    }
  }
});

test("非专有名词文案不与 en 完全相同（白名单注明理由）", () => {
  // 语言菜单必须用本语言名称，天然与 en 相同。
  // OK：macOS 各语言通用，不算未翻译。
  // Link：德语/葡语 Apple 系统菜单即用 “Link”。
  // Format / Image：法语/德语 Apple 系统菜单即用 “Format” / “Image”。
  const SAME_AS_EN = new Set([
    "common.confirm", // OK
    "menu.format", // fr/de 使用 Format
    "menu.image", // fr 使用 Image
    "image.alt", // fr 使用 Image
    "menu.link", // de/pt-BR 使用 Link
    "shortcuts.link", // de/pt-BR 使用 Link
  ]);
  const problems = [];
  for (const lang of LANGS) {
    if (lang === "en") continue;
    for (const key of Object.keys(en)) {
      if (key.startsWith("language.native") || SAME_AS_EN.has(key)) continue;
      if (JSON.stringify(LOCALES[lang][key]) === JSON.stringify(en[key])) problems.push(`${lang}: ${key}`);
    }
  }
  assert.deepEqual(problems, []);
});

test("有损编码提示区分原地覆盖与另存目标", () => {
  for (const lang of LANGS) {
    assert.ok("dialogs.lossyMessageInPlace" in LOCALES[lang], `${lang} 缺 dialogs.lossyMessageInPlace`);
    assert.notEqual(
      JSON.stringify(LOCALES[lang]["dialogs.lossyMessage"]),
      JSON.stringify(LOCALES[lang]["dialogs.lossyMessageInPlace"]),
      `${lang} 两种有损保存场景不应共用同一文案`,
    );
  }
  setLang("en");
  assert.match(t("dialogs.lossyMessageInPlace", { name: "a.md" }), /original file/);
  assert.match(t("dialogs.lossyMessage", { name: "a.md" }), /target file/);
  setLang("zh-CN");
  assert.match(t("dialogs.lossyMessageInPlace", { name: "a.md" }), /原文件/);
  assert.match(t("dialogs.lossyMessage", { name: "a.md" }), /目标文件/);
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

test("占位符替换与 CLDR 复数", () => {
  setLang("en");
  assert.equal(t("common.itemCount", { count: 1 }), "1 item");
  assert.equal(t("common.itemCount", { count: 3 }), "3 items");

  setLang("zh-CN");
  assert.equal(t("common.itemCount", { count: 3 }), "3 项");
  assert.equal(t("dialogs.closeTabMessage", { name: "a.md" }), "「a.md」有未保存的修改，关闭前要保存吗？");

  setLang("zh-TW");
  assert.equal(t("common.itemCount", { count: 3 }), "3 項");
  assert.equal(t("dialogs.closeTabMessage", { name: "a.md" }), "「a.md」有未儲存的修改，關閉前要儲存嗎？");

  setLang("ja");
  assert.equal(t("common.itemCount", { count: 3 }), "3 項目");

  setLang("ko");
  assert.equal(t("common.itemCount", { count: 3 }), "3개");

  setLang("es");
  assert.equal(t("common.itemCount", { count: 1 }), "1 elemento");
  assert.equal(t("common.itemCount", { count: 3 }), "3 elementos");

  setLang("fr");
  assert.equal(t("common.itemCount", { count: 1 }), "1 élément");
  assert.equal(t("common.itemCount", { count: 3 }), "3 éléments");

  setLang("de");
  assert.equal(t("common.itemCount", { count: 1 }), "1 Element");
  assert.equal(t("common.itemCount", { count: 3 }), "3 Elemente");

  setLang("pt-BR");
  assert.equal(t("common.itemCount", { count: 1 }), "1 item");
  assert.equal(t("common.itemCount", { count: 3 }), "3 itens");

  setLang("ru");
  assert.equal(t("common.itemCount", { count: 1 }), "1 элемент");
  assert.equal(t("common.itemCount", { count: 2 }), "2 элемента");
  assert.equal(t("common.itemCount", { count: 5 }), "5 элементов");
  assert.equal(t("common.itemCount", { count: 21 }), "21 элемент");
  assert.equal(t("common.itemCount", { count: 22 }), "22 элемента");
  assert.equal(t("common.itemCount", { count: 25 }), "25 элементов");
});

test("语言菜单固定顺序与本语言名称", () => {
  assert.deepEqual(SUPPORTED_LANGS, ["zh-CN", "zh-TW", "en", "ja", "ko", "es", "fr", "de", "pt-BR", "ru"]);
  const expected = {
    "zh-CN": "简体中文",
    "zh-TW": "繁體中文",
    en: "English",
    ja: "日本語",
    ko: "한국어",
    es: "Español",
    fr: "Français",
    de: "Deutsch",
    "pt-BR": "Português (Brasil)",
    ru: "Русский",
  };
  setLang("en");
  for (const lang of SUPPORTED_LANGS) {
    assert.equal(t(LANG_META[lang].nativeKey), expected[lang]);
    assert.equal(LANG_META[lang].dir, "ltr");
  }
});

test("CJK 字体栈随语言切换，避免繁/日/韩字形错用", () => {
  assert.match(fontStackFor("zh-CN"), /PingFang SC/);
  assert.match(fontStackFor("zh-TW"), /PingFang TC/);
  assert.match(fontStackFor("ja"), /Hiragino Sans/);
  assert.match(fontStackFor("ko"), /Apple SD Gothic Neo/);
  assert.doesNotMatch(fontStackFor("en"), /PingFang|Hiragino Sans CNS|Apple SD Gothic Neo/);
});

test("matchLanguage：繁简分流、pt→pt-BR、es/fr/de/ja/ko/ru、未知→en", () => {
  assert.equal(matchLanguage("zh-Hans"), "zh-CN");
  assert.equal(matchLanguage("zh-CN"), "zh-CN");
  assert.equal(matchLanguage("zh_CN"), "zh-CN");
  assert.equal(matchLanguage("zh-SG"), "zh-CN");
  assert.equal(matchLanguage("zh"), "zh-CN");
  assert.equal(matchLanguage("zh-TW"), "zh-TW");
  assert.equal(matchLanguage("zh-Hant"), "zh-TW");
  assert.equal(matchLanguage("zh-Hant-HK"), "zh-TW");
  assert.equal(matchLanguage("zh-HK"), "zh-TW");
  assert.equal(matchLanguage("zh-MO"), "zh-TW");
  assert.equal(matchLanguage("en-US"), "en");
  assert.equal(matchLanguage("ja"), "ja");
  assert.equal(matchLanguage("ja-JP"), "ja");
  assert.equal(matchLanguage("ko-KR"), "ko");
  assert.equal(matchLanguage("es-419"), "es");
  assert.equal(matchLanguage("fr-CA"), "fr");
  assert.equal(matchLanguage("de-AT"), "de");
  assert.equal(matchLanguage("pt"), "pt-BR");
  assert.equal(matchLanguage("pt-PT"), "pt-BR");
  assert.equal(matchLanguage("pt-BR"), "pt-BR");
  assert.equal(matchLanguage("ru-RU"), "ru");
  assert.equal(matchLanguage("it-IT"), "en");
  assert.equal(matchLanguage(""), "en");
});

test("pickLanguage：跳过未知语言，取首个可用语言", () => {
  assert.equal(pickLanguage(["zh-Hans-CN", "en-US"]), "zh-CN");
  assert.equal(pickLanguage(["en-GB", "zh-CN"]), "en");
  assert.equal(pickLanguage(["zh-TW", "en"]), "zh-TW");
  assert.equal(pickLanguage(["de-DE", "fr-FR"]), "de");
  assert.equal(pickLanguage(["xx-YY", "ru-RU"]), "ru");
  assert.equal(pickLanguage(["fr-FR"]), "fr");
  assert.equal(pickLanguage([]), "en");
});

test("errorText / warningText 按当前语言渲染 code", () => {
  setLang("en");
  assert.equal(
    errorText({ kind: "unencodable", code: "unencodable", params: { encoding: "GB18030" } }),
    en["error.unencodable"].replace("{encoding}", "GB18030"),
  );
  assert.equal(warningText({ code: "mixedEol", params: {} }), en["warning.mixedEol"]);

  setLang("de");
  assert.equal(
    errorText({ kind: "unencodable", code: "unencodable", params: { encoding: "GB18030" } }),
    de["error.unencodable"].replace("{encoding}", "GB18030"),
  );

  setLang("zh-CN");
  assert.equal(errorText({ kind: "conflict", code: "conflict", params: {} }), zhCN["error.conflict"]);
});

test("后端错误/警告 code 在每种语言都有对应文案", () => {
  const errorCodes = [
    "io", "badPath", "unencodable", "emptyOverwrite", "conflict", "tooLarge",
    "binaryFile", "symlinkUnresolved", "assetScope", "base64Decode",
    "unknownEncoding", "noMainWindow", "printFailed", "saveTestFailure",
  ];
  const warningCodes = [
    "utf8BomInvalid", "utf16DecodeErrors", "forcedDecodeErrors", "autoDecodeErrors",
    "nonUtf8Opened", "mixedEol", "lossyContent",
  ];
  for (const lang of LANGS) {
    for (const code of errorCodes) assert.ok(`error.${code}` in LOCALES[lang], `${lang} 缺 error.${code}`);
    for (const code of warningCodes) assert.ok(`warning.${code}` in LOCALES[lang], `${lang} 缺 warning.${code}`);
  }
});

test("源码中静态 t()/tr() key 都存在于 en 文案", () => {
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
      if (!(m[1] in en)) missing.push(`${path.relative(root, f)}: ${m[1]}`);
    }
  }
  assert.deepEqual(missing, []);
});
