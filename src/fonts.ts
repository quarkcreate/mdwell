// 界面/导出统一字体栈：按语言选择 CJK 字体，避免繁体/日文/韩文字形错用简体。
export function fontStackFor(lang: string): string {
  switch (lang) {
    case "zh-CN":
      return '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif';
    case "zh-TW":
      return '-apple-system, BlinkMacSystemFont, "PingFang TC", "Hiragino Sans CNS", "Microsoft JhengHei", "Noto Sans TC", system-ui, sans-serif';
    case "ja":
      return '-apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Noto Sans JP", system-ui, sans-serif';
    case "ko":
      return '-apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", system-ui, sans-serif';
    default:
      return '-apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", system-ui, sans-serif';
  }
}

export const UI_FONT_STACK = fontStackFor("en");

export const MONO_FONT_STACK =
  '"SF Mono", Menlo, Consolas, "Cascadia Mono", "PingFang SC", "Hiragino Sans", monospace';
