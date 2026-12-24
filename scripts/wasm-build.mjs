// 独立的 WASM 构建入口：用单独的 CARGO_TARGET_DIR，避免与 tauri dev 抢 target 目录锁。
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const exe = path.join(root, "node_modules", "wasm-pack", "binary", "wasm-pack.exe");
const args = [
  "build",
  "crates/md-core",
  "--target",
  "web",
  "--release",
  "--no-opt",
  "--out-dir",
  path.join(root, "src", "wasm", "pkg"),
  "--out-name",
  "md_core",
];

const child = spawn(existsSync(exe) ? exe : "wasm-pack", args, {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, CARGO_TARGET_DIR: path.join(root, "target-wasm") },
});

child.on("exit", (code) => process.exit(code ?? 1));
child.on("error", (err) => {
  console.error("[wasm-build]", err);
  process.exit(1);
});
