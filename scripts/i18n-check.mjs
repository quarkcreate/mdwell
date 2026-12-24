// 扫描 src/ 与 index.html 中残留的硬编码中文字符串（排除 locales/注释/已登记白名单）。
// 用法：node scripts/i18n-check.mjs  （有未登记残留时 exit 1）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const HAN = /[\u4e00-\u9fff]/;

/** 白名单：非产品界面或开发期诊断代码，保留中文不影响用户界面语言。 */
const WHITELIST = new Map([
  ["src/poc/imePoc.ts", "开发期 IME 门禁 POC（仅 ?poc=ime 入口，不随正常产品界面出现）"],
  ["src/editor/smoke.ts", "未被入口引用的冒烟页（历史开发诊断）"],
  ["src/editor/tableToolbar.ts", "未被引用的旧表格浮动工具栏（保留代码，不参与产品 UI）"],
]);

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "locales" || entry.name === "node_modules") continue;
      out.push(...walk(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const findings = [];
for (const file of walk(path.join(root, "src"))) {
  const rel = path.relative(root, file).split(path.sep).join("/");
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const visit = (node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      if (HAN.test(node.text)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        findings.push({ file: rel, line: line + 1, text: node.text.replace(/\s+/g, " ").trim() });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

const htmlPath = path.join(root, "index.html");
if (fs.existsSync(htmlPath)) {
  fs.readFileSync(htmlPath, "utf8")
    .split("\n")
    .forEach((line, i) => {
      if (HAN.test(line)) findings.push({ file: "index.html", line: i + 1, text: line.trim() });
    });
}

let failed = false;
for (const f of findings) {
  const reason = WHITELIST.get(f.file);
  if (reason) {
    console.log(`[whitelist] ${f.file}:${f.line} — ${reason}`);
    continue;
  }
  failed = true;
  console.error(`${f.file}:${f.line}: ${f.text}`);
}
if (failed) {
  console.error("\ni18n-check: 发现未国际化的中文字符串（见上）。");
  process.exit(1);
}
console.log(`i18n-check: OK（${findings.length} 处为白名单内的开发期中文）`);
