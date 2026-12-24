// 生成 M1 编码往返测试文件（UTF-8/LF、UTF-8 BOM/CRLF、GB18030）
// 用法: node scripts/make-fixtures.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(root, "fixtures");
mkdirSync(dir, { recursive: true });

const text = (eol) => ["# 编码测试", "", "中文内容：你好，世界。", "English line.", ""].join(eol);

// 1) UTF-8, LF
writeFileSync(path.join(dir, "utf8-lf.md"), Buffer.from(text("\n"), "utf-8"));

// 2) UTF-8 + BOM, CRLF
writeFileSync(
  path.join(dir, "utf8-bom-crlf.md"),
  Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text("\r\n"), "utf-8")]),
);

// 3) GB18030（Node 无内置 GB18030 编码器，这里用已知字节序列）
// "中文测试" in GBK/GB18030: D6 D0 CE C4 B2 E2 CA D4
const gbkBytes = Buffer.from([
  0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4, // 中文测试
  0x0a,
  0x41, 0x42, 0x43, 0x0a, // ABC
]);
writeFileSync(path.join(dir, "gb18030.md"), gbkBytes);

// 4) UTF-16LE + BOM
writeFileSync(
  path.join(dir, "utf16le-bom.md"),
  Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("# 标题\n中文 UTF-16\n", "utf16le")]),
);

console.log("fixtures written to", dir);
