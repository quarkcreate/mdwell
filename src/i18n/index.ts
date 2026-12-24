// 轻量 i18n：文案对象 + 点号 key + {name} 占位 + 简单复数（one/other）。
import { en } from "./locales/en.ts";
import { zhCN, type MessageKey } from "./locales/zh-CN.ts";
import type { MessageValue } from "./types";

export type { MessageKey } from "./locales/zh-CN.ts";
export type Lang = "zh-CN" | "en";
export type LangDir = "ltr" | "rtl";

export const SUPPORTED_LANGS: readonly Lang[] = ["zh-CN", "en"];
export const LANG_STORAGE_KEY = "mdwell.lang";
const DEFAULT_LANG: Lang = "en";

const LOCALES: Record<Lang, Record<MessageKey, MessageValue>> = {
  "zh-CN": zhCN as unknown as Record<MessageKey, MessageValue>,
  en,
};

/** 语言元数据：本语言名称（用于语言菜单，不随界面语言变化）。 */
export const LANG_META: Record<Lang, { nativeKey: MessageKey; dir: LangDir }> = {
  "zh-CN": { nativeKey: "language.nativeZhCN", dir: "ltr" },
  en: { nativeKey: "language.nativeEn", dir: "ltr" },
};

export type LangCandidate = Lang | "zh-TW";

/** BCP-47 标签 → 候选语言。zh-TW/zh-Hant 预留给后续语言包。 */
export function matchLanguage(tag: string): LangCandidate {
  const t = tag.trim().toLowerCase().replace(/_/g, "-");
  if (!t) return "en";
  if (t === "zh" || /^zh-(hans|cn|sg|my)(-|$)/.test(t)) return "zh-CN";
  if (/^zh-(hant|tw|hk|mo)(-|$)/.test(t)) return "zh-TW";
  if (/^en(-|$)/.test(t)) return "en";
  return "en";
}

export function isSupportedLang(lang: string): lang is Lang {
  return (SUPPORTED_LANGS as readonly string[]).includes(lang);
}

/** 从一组语言标签里挑第一个可用的语言；zh-TW 等未实现语言会继续找，最终回退 en。 */
export function pickLanguage(tags: readonly string[]): Lang {
  for (const tag of tags) {
    const candidate = matchLanguage(tag);
    if (isSupportedLang(candidate)) return candidate;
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

function selectPlural(value: { one: string; other: string }, params?: Params): string {
  const count = Number(params?.count ?? 0);
  try {
    const category = new Intl.PluralRules(currentLang).select(count);
    if (category === "one") return value.one;
  } catch {
    /* 回退 other */
  }
  return value.other;
}

type Params = Record<string, string | number>;

function interpolate(template: string, params?: Params): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    params[name] === undefined ? match : String(params[name]),
  );
}

/**
 * 取文案：当前语言 → 英文 → key 本身。
 * 复数对象按 Intl.PluralRules 选择 one/other（读取 params.count）。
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
