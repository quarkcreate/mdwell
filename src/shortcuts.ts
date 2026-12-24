// 快捷键提示格式化：macOS 用 ⌘/⇧/⌥，Windows/Linux 保持 Ctrl/Shift/Alt。
export const isMac = /Macintosh|Mac OS X/.test(navigator.userAgent);

/**
 * 把提示串里的修饰键转成当前平台写法。
 * 支持单个组合键与整段文本（如 "Ctrl+N / Ctrl+Shift+S"、快捷键帮助表）。
 * 非 macOS 原样返回，保证 Windows 行为与文案不变。
 */
export function formatShortcut(hint: string): string {
  if (!isMac) return hint;
  return hint
    .replace(/Ctrl\+/g, "⌘")
    .replace(/Shift\+/g, "⇧")
    .replace(/Alt\+/g, "⌥");
}

// 替换：macOS 的 ⌘H 被系统「隐藏应用」占用，改用 ⌘⌥F（与 VS Code 一致）。
export const REPLACE_SHORTCUT = isMac ? "Ctrl+Alt+F" : "Ctrl+H";
// 行内代码：macOS 的 ⌘` 是系统「切换窗口」，改用 ⌘⇧C。
export const INLINE_CODE_SHORTCUT = isMac ? "Ctrl+Shift+C" : "Ctrl+`";
// 与 INLINE_CODE_SHORTCUT 对应的 CodeMirror keymap 键名。
export const INLINE_CODE_KEY = isMac ? "Mod-Shift-c" : "Mod-`";
// 引用：macOS 的 ⌘⇧Q 是系统「注销登录」，改用 ⌘⇧.。
export const QUOTE_SHORTCUT = isMac ? "Ctrl+Shift+." : "Ctrl+Shift+Q";
// 与 QUOTE_SHORTCUT 对应的 CodeMirror keymap 键名。
export const QUOTE_KEY = isMac ? "Mod-Shift-." : "Mod-Shift-q";
