import katexCss from "katex/dist/katex.min.css?raw";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { renderHtml } from "../wasm/loader";
import { writeExportFile } from "../services/api";
import { isMac } from "../shortcuts";
import { resolveExportImagePath } from "../paths";
import { sanitizeExportDom } from "./sanitize";
import { getLang, getLangDir } from "../i18n";
import { fontStackFor, MONO_FONT_STACK } from "../fonts";

const exportCss = () => `
body { font-family: ${fontStackFor(getLang())}; max-width: 860px; margin: 32px auto; padding: 0 24px; line-height: 1.7; color: #1f2328; }
h1,h2,h3,h4,h5,h6 { line-height: 1.35; margin: 1.2em 0 0.5em; }
h1 { font-size: 1.9em; } h2 { font-size: 1.55em; } h3 { font-size: 1.3em; }
code { font-family: ${MONO_FONT_STACK}; background: rgba(127,127,127,.13); padding: 1px 4px; border-radius: 4px; font-size: .92em; }
pre { background: rgba(127,127,127,.08); padding: 12px 16px; border-radius: 6px; overflow-x: auto; }
pre code { background: none; padding: 0; }
blockquote { border-left: 3px solid #d0d7de; margin: 0; padding-left: 14px; color: #57606a; }
table { border-collapse: collapse; margin: 12px 0; }
th, td { border: 1px solid #d0d7de; padding: 6px 12px; }
th { background: rgba(127,127,127,.08); }
img { max-width: 100%; }
hr { border: none; border-top: 2px solid #d0d7de; margin: 20px 0; }
.math-display, .katex-display { text-align: center; margin: 12px 0; }
@media print {
  body { max-width: none; margin: 0; }
  @page { size: A4; margin: 18mm 16mm; }
  h1, h2, h3 { break-after: avoid; }
  pre, table, blockquote { break-inside: avoid; }
}
`;

// 打印专用样式：全部限定在 @media print 与 #print-root 内，屏幕布局不受影响。
// （导出的独立 HTML 仍使用上面的 EXPORT_CSS。）
const printCss = () => `
@media print {
  #print-root { font-family: ${fontStackFor(getLang())}; color: #1f2328; line-height: 1.7; }
  #print-root h1, #print-root h2, #print-root h3, #print-root h4, #print-root h5, #print-root h6 { line-height: 1.35; margin: 1.2em 0 0.5em; }
  #print-root h1 { font-size: 1.9em; } #print-root h2 { font-size: 1.55em; } #print-root h3 { font-size: 1.3em; }
  #print-root code { font-family: ${MONO_FONT_STACK}; background: rgba(127,127,127,.13); padding: 1px 4px; border-radius: 4px; font-size: .92em; }
  #print-root pre { background: rgba(127,127,127,.08); padding: 12px 16px; border-radius: 6px; overflow-x: auto; }
  #print-root pre code { background: none; padding: 0; }
  #print-root blockquote { border-left: 3px solid #d0d7de; margin: 0; padding-left: 14px; color: #57606a; }
  #print-root table { border-collapse: collapse; margin: 12px 0; }
  #print-root th, #print-root td { border: 1px solid #d0d7de; padding: 6px 12px; }
  #print-root th { background: rgba(127,127,127,.08); }
  #print-root img { max-width: 100%; }
  #print-root hr { border: none; border-top: 2px solid #d0d7de; margin: 20px 0; }
  #print-root .math-display, #print-root .katex-display { text-align: center; margin: 12px 0; }
  #print-root h1, #print-root h2, #print-root h3 { break-after: avoid; }
  #print-root pre, #print-root table, #print-root blockquote { break-inside: avoid; }
  @page { size: A4; margin: 18mm 16mm; }
}
`;

async function renderMath(container: HTMLElement): Promise<void> {
  const katex = (await import("katex")).default;
  const nodes = Array.from(container.querySelectorAll(".math"));
  for (const el of nodes) {
    const tex = el.textContent ?? "";
    const display = el.classList.contains("math-display") || el.tagName === "DIV";
    try {
      el.innerHTML = katex.renderToString(tex, {
        displayMode: display,
        throwOnError: false,
        strict: "ignore",
        trust: false,
      });
    } catch {
      /* 保留原文 */
    }
  }
}

export async function buildExportHtml(source: string, title: string): Promise<string> {
  const body = await renderHtml(source, {
    tables: true,
    math: true,
    footnotes: true,
    taskLists: true,
    strikethrough: true,
  });
  const container = document.createElement("div");
  container.innerHTML = body;
  // 默认移除脚本 / on* 事件 / javascript:、data:text/html 链接（保留普通 HTML 与 style）
  sanitizeExportDom(container);
  await renderMath(container);

  const safeTitle = title.replace(/[<>&"]/g, (c) =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c] ?? c,
  );

  return `<!doctype html>
<html lang="${getLang()}" dir="${getLangDir()}">
<head>
<meta charset="utf-8">
<title>${safeTitle}</title>
<style>${katexCss}</style>
<style>${exportCss()}</style>
</head>
<body>
${container.innerHTML}
</body>
</html>`;
}

export async function exportToHtmlFile(source: string, title: string, path: string): Promise<number> {
  const html = await buildExportHtml(source, title);
  return writeExportFile(path, html);
}

/// 当前打印任务的清理函数（下一次导出前先清掉上一次的残留）。
let cancelActivePrint: (() => void) | null = null;

/**
 * 打印 / 导出 PDF。
 * - macOS 用 Tauri 原生 Webview::print（WKWebView 里 window.print 不可靠），失败再回退；
 * - #print-root 在打印结束（afterprint）或 120s 后才移除，打印面板是异步的，立刻移除会打印空白；
 * - 屏幕上是 display:none（见 base.css），仅在打印媒体里显示。
 */
export async function printToPdf(
  source: string,
  title: string,
  docPath: string | null = null,
): Promise<void> {
  const html = await buildExportHtml(source, title);
  const doc = new DOMParser().parseFromString(html, "text/html");

  // 清掉上一次可能还留着的打印节点
  cancelActivePrint?.();
  document.getElementById("print-root")?.remove();

  const root = document.createElement("div");
  root.id = "print-root";
  // 打印样式只放 @media print + #print-root：不再收集文档全部 <style>，
  // 避免 EXPORT_CSS 的 body max-width/margin 在打印期间改变主窗口布局。
  const style = document.createElement("style");
  style.textContent = `${katexCss}\n${printCss()}`;
  root.appendChild(style);

  const holder = document.createElement("div");
  holder.innerHTML = doc.body.innerHTML;
  // 本地图片换成 asset 协议的绝对地址：打印页里相对路径会按页面 URL 解析而裂图
  if (docPath) {
    for (const img of Array.from(holder.querySelectorAll("img"))) {
      const abs = resolveExportImagePath(img.getAttribute("src") ?? "", docPath);
      if (!abs) continue;
      try {
        img.setAttribute("src", convertFileSrc(abs));
      } catch {
        /* 保持原 src */
      }
    }
  }
  root.appendChild(holder);
  document.body.appendChild(root);

  const prevTitle = document.title;
  document.title = title;
  await document.fonts.ready.catch(() => undefined);
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

  let timer: number | undefined;
  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    if (timer !== undefined) window.clearTimeout(timer);
    window.removeEventListener("afterprint", cleanup);
    if (root.isConnected) root.remove();
    if (document.title === title) document.title = prevTitle;
    if (cancelActivePrint === cleanup) cancelActivePrint = null;
  };
  cancelActivePrint = cleanup;
  window.addEventListener("afterprint", cleanup);
  // 兜底：即使没有 afterprint 也不长期占用 DOM
  timer = window.setTimeout(cleanup, 120_000);

  let native = false;
  if (isMac) {
    try {
      await invoke("print_page");
      native = true;
    } catch {
      native = false;
    }
  }
  if (!native) window.print();
}
