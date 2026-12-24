// i18n 文案值：普通字符串或按语言 CLDR 规则的复数对象。
export interface PluralValue {
  one?: string;
  few?: string;
  many?: string;
  other: string;
}
export type MessageValue = string | PluralValue;
export type Messages = Record<string, MessageValue>;
