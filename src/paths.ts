// 跨平台路径拼接的纯函数（macOS 用 "/"，Windows 用 "\"）。
// 不依赖 DOM/Tauri，便于 node:test 直接单测。

export type PathSep = "/" | "\\";

/** POSIX 绝对路径、Windows 盘符路径、UNC 路径都算绝对路径。 */
export function isAbsolutePath(p: string): boolean {
  return p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");
}

/** 按文档路径风格选分隔符：Windows 反斜杠路径用 "\"，其余（含 POSIX）用 "/"。 */
export function detectSep(path: string): PathSep {
  return path.includes("\\") && !path.startsWith("/") ? "\\" : "/";
}

/** 取目录部分；保留根目录（"/" 或 "C:\"），无目录时返回空串。 */
export function dirname(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  if (i < 0) return "";
  return i === 0 ? p.slice(0, 1) : p.slice(0, i);
}

/** 把相对路径里的两种分隔符统一成目标分隔符（跨平台写出的文档也能找到图片）。 */
export function normalizeRelSeparators(rel: string, sep: PathSep): string {
  return sep === "/" ? rel.replace(/\\/g, "/") : rel.replace(/\//g, "\\");
}

/** 拼接路径；空目录/根目录都不会拼出 "\a.png" 这类错误路径。 */
export function joinPath(dir: string, rel: string, sep: PathSep): string {
  const r = rel.replace(/^[\\/]+/, "");
  if (dir === "") return r;
  const trimmed = dir.replace(/[\\/]+$/, "");
  if (trimmed === "") return `${dir[0]}${r}`; // "/" 或 "\\" 根目录
  return `${trimmed}${sep}${r}`;
}

/**
 * 解析文档内本地图片引用的绝对文件路径。
 * 已是绝对路径则原样返回；相对路径按文档所在目录与平台分隔符拼接。
 */
export function resolveImageFilePath(src: string, docPath: string): string {
  if (isAbsolutePath(src)) return src;
  const sep = detectSep(docPath);
  return joinPath(dirname(docPath), normalizeRelSeparators(src, sep), sep);
}

/** markdown 图片 src 中的 URL 编码还原。 */
export function decodePathComponent(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** 远程/内嵌图片（导出时保持原样，不做本地路径解析）。 */
export function isRemoteSrc(src: string): boolean {
  return /^(https?:|data:|blob:|file:)/i.test(src);
}

/**
 * 导出/打印用：把本地图片 src 解析成绝对文件路径；远程图片或无文档路径返回 null。
 */
export function resolveExportImagePath(src: string, docPath: string | null): string | null {
  if (!docPath || isRemoteSrc(src)) return null;
  const clean = src.replace(/^<|>$/g, "");
  return resolveImageFilePath(decodePathComponent(clean), docPath);
}
