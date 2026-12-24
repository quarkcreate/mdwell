// 轻量 i18n：文案对象 + 点号 key + {name} 占位 + CLDR 复数（Intl.PluralRules）。
import { de } from "./locales/de.ts";
import { en } from "./locales/en.ts";
import { es } from "./locales/es.ts";
import { fr } from "./locales/fr.ts";
import { ja } from "./locales/ja.ts";
import { ko } from "./locales/ko.ts";
import { ptBR } from "./locales/pt-BR.ts";
import { ru } from "./locales/ru.ts";
import { zhCN, type MessageKey } from "./locales/zh-CN.ts";
import { zhTW } from "./locales/zh-TW.ts";
import { fontStackFor } from "../fonts.ts";
import type { MessageValue } from "./types.ts";

export type { MessageKey } from "./locales/zh-CN.ts";
export type Lang = "zh-CN" | "zh-TW" | "en" | "ja" | "ko" | "es" | "fr" | "de" | "pt-BR" | "ru";
export type LangDir = "ltr" | "rtl";

/** 语言菜单的固定顺序。 */
export const SUPPORTED_LANGS: readonly Lang[] = [
  "zh-CN",
  "zh-TW",
  "en",
  "ja",
  "ko",
  "es",
  "fr",
  "de",
  "pt-BR",
  "ru",
];

export const LANG_STORAGE_KEY = "mdwell.lang";
const DEFAULT_LANG: Lang = "en";

const LOCALES: Record<Lang, Record<MessageKey, MessageValue>> = {
  "zh-CN": zhCN as unknown as Record<MessageKey, MessageValue>,
  "zh-TW": zhTW,
  en,
  ja,
  ko,
  es,
  fr,
  de,
  "pt-BR": ptBR,
  ru,
};

/** 语言元数据：本语言名称（用于语言菜单，不随界面语言变化）与书写方向。 */
export const LANG_META: Record<Lang, { nativeKey: MessageKey; dir: LangDir }> = {
  "zh-CN": { nativeKey: "language.nativeZhCN", dir: "ltr" },
  "zh-TW": { nativeKey: "language.nativeZhTW", dir: "ltr" },
  en: { nativeKey: "language.nativeEn", dir: "ltr" },
  ja: { nativeKey: "language.nativeJa", dir: "ltr" },
  ko: { nativeKey: "language.nativeKo", dir: "ltr" },
  es: { nativeKey: "language.nativeEs", dir: "ltr" },
  fr: { nativeKey: "language.nativeFr", dir: "ltr" },
  de: { nativeKey: "language.nativeDe", dir: "ltr" },
  "pt-BR": { nativeKey: "language.nativePtBR", dir: "ltr" },
  ru: { nativeKey: "language.nativeRu", dir: "ltr" },
};

function resolveLanguage(tag: string): Lang | null {
  const t = tag.trim().toLowerCase().replace(/_/g, "-");
  if (!t) return null;
  if (t === "zh" || /^zh-(hans|cn|sg|my)(-|$)/.test(t)) return "zh-CN";
  if (/^zh-(hant|tw|hk|mo)(-|$)/.test(t)) return "zh-TW";
  if (/^en(-|$)/.test(t)) return "en";
  if (/^ja(-|$)/.test(t)) return "ja";
  if (/^ko(-|$)/.test(t)) return "ko";
  if (/^es(-|$)/.test(t)) return "es";
  if (/^fr(-|$)/.test(t)) return "fr";
  if (/^de(-|$)/.test(t)) return "de";
  if (t === "pt" || /^pt(-|$)/.test(t)) return "pt-BR";
  if (/^ru(-|$)/.test(t)) return "ru";
  return null;
}

/** BCP-47 标签 → 支持的语言；未知语言回退 en。 */
export function matchLanguage(tag: string): Lang {
  return resolveLanguage(tag) ?? "en";
}

export function isSupportedLang(lang: string): lang is Lang {
  return (SUPPORTED_LANGS as readonly string[]).includes(lang);
}

/** 从一组语言标签里挑第一个可用的语言，全部未知则 en。 */
export function pickLanguage(tags: readonly string[]): Lang {
  for (const tag of tags) {
    const candidate = resolveLanguage(tag);
    if (candidate) return candidate;
  }
  return DEFAULT_LANG;
}

export function detectSystemLanguage(): Lang {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  const tags =
    nav && Array.isArray(nav.languages) && nav.languages.length > 0
      ? nav.languages
      : nav
        ? [nav.language]
        : [];
  return pickLanguage(tags);
}

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readStoredLang(): Lang | null {
  try {
    const value = storage()?.getItem(LANG_STORAGE_KEY) ?? null;
    return value && isSupportedLang(value) ? value : null;
  } catch {
    return null;
  }
}

let currentLang: Lang = readStoredLang() ?? detectSystemLanguage();

const listeners = new Set<(lang: Lang) => void>();

function applyDocumentLang(): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = currentLang;
  document.documentElement.dir = LANG_META[currentLang].dir;
  // 字体栈随语言切换：CJK 语言用对应字形（繁体/日文/韩文）
  document.documentElement.style.setProperty("--ui-font", fontStackFor(currentLang));
}

applyDocumentLang();

export function getLang(): Lang {
  return currentLang;
}

export function getLangDir(): LangDir {
  return LANG_META[currentLang].dir;
}

/** 手动选择语言：立即生效并持久化；返回是否发生了变化。 */
export function setLang(lang: Lang): boolean {
  if (!isSupportedLang(lang) || lang === currentLang) return false;
  currentLang = lang;
  try {
    storage()?.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    /* 隐私模式等无法持久化时仍立即生效 */
  }
  applyDocumentLang();
  for (const cb of Array.from(listeners)) cb(lang);
  return true;
}

export function onLangChange(cb: (lang: Lang) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

type Params = Record<string, string | number>;

function selectPlural(value: { one?: string; few?: string; many?: string; other: string }, params?: Params): string {
  const count = Number(params?.count ?? 0);
  try {
    const category = new Intl.PluralRules(currentLang).select(count);
    const chosen = (value as Record<string, string | undefined>)[category];
    if (chosen !== undefined) return chosen;
  } catch {
    /* 回退 other */
  }
  return value.other;
}

function interpolate(template: string, params?: Params): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    params[name] === undefined ? match : String(params[name]),
  );
}

/**
 * 取文案：当前语言 → 英文 → key 本身。
 * 复数对象按 Intl.PluralRules 选择（读取 params.count）。
 */
export function t(key: MessageKey | string, params?: Params): string {
  const primary = LOCALES[currentLang][key as MessageKey];
  let value: MessageValue | undefined = primary;
  if (value === undefined) value = LOCALES.en[key as MessageKey];
  if (value === undefined) return key;
  const template = typeof value === "string" ? value : selectPlural(value, params);
  return interpolate(template, params);
}

export function formatNumber(n: number): string {
  try {
    return new Intl.NumberFormat(currentLang).format(n);
  } catch {
    return String(n);
  }
}
