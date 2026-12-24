// 导出 HTML 的最小安全过滤：脚本、事件属性、危险 URL 协议。
// 纯 URL 判定可在 node 测试；DOM 清理只在浏览器/WebView 里运行。

/** 判断导出 URL 是否应被移除（javascript: / data:text/html，忽略空白与控制字符）。 */
export function isUnsafeExportUrl(value: string): boolean {
  const cleaned = value
    .replace(/[\u0000-\u0020\u007f-\u009f]+/g, "")
    .toLowerCase();
  return cleaned.startsWith("javascript:") || cleaned.startsWith("data:text/html");
}

/** 移除 <script>、on* 事件属性与危险 URL；保留其它普通 HTML 与 style。 */
export function sanitizeExportDom(root: ParentNode): void {
  for (const script of Array.from(root.querySelectorAll("script"))) script.remove();
  for (const el of Array.from(root.querySelectorAll("*"))) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on")) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (
        (name === "href" ||
          name === "src" ||
          name === "xlink:href" ||
          name === "action" ||
          name === "formaction") &&
        isUnsafeExportUrl(attr.value)
      ) {
        el.removeAttribute(attr.name);
      }
    }
  }
}
