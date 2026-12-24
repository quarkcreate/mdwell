// i18n 文案值：普通字符串或简单复数（one/other）。
export type MessageValue = string | { one: string; other: string };
export type Messages = Record<string, MessageValue>;
