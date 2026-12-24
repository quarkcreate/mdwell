import { t } from "./index.ts";

interface Coded {
  code: string;
  params?: Record<string, unknown>;
}

function asCoded(value: unknown): Coded | null {
  if (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    typeof (value as { code?: unknown }).code === "string"
  ) {
    return value as Coded;
  }
  return null;
}

function stringParams(params: Record<string, unknown> | undefined): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(params ?? {})) {
    if (typeof v === "string" || typeof v === "number") out[k] = v;
    else if (v != null) out[k] = String(v);
  }
  return out;
}

/** 后端稳定错误码 → 当前语言文案；未知 code 回退到通用文案并带上 code。 */
export function errorText(err: unknown): string {
  const coded = asCoded(err);
  if (coded) {
    const key = `error.${coded.code}`;
    const text = t(key, stringParams(coded.params));
    return text === key ? t("error.generic", { detail: coded.code }) : text;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

/** 后端稳定 warning code → 当前语言文案；未知 code 原样显示 code。 */
export function warningText(w: Coded): string {
  const key = `warning.${w.code}`;
  const text = t(key, stringParams(w.params));
  return text === key ? w.code : text;
}
