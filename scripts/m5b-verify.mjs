// M5b 单实例转发验证：由脚本真实启动第二实例，首实例应新增对应标签
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PORT = process.env.CDP_PORT ?? "9333";
const BASE = `http://127.0.0.1:${PORT}`;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  const list = await (await fetch(`${BASE}/json/list`)).json();
  const page = list.find(
    (t) =>
      t.type === "page" &&
      (t.url.startsWith("http://tauri.localhost") || t.url.startsWith("http://localhost:1420")),
  );
  if (!page) throw new Error("未找到应用页面");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", rej, { once: true });
  });
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  return { ws, send };
}

async function evaluate(send, expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result?.value;
}

async function main() {
  const exe = process.env.MDWELL_EXE ?? path.join(root, "target", "release", "mdwell.exe");
  if (!existsSync(exe)) throw new Error(`未找到第二实例可执行文件：${exe}`);

  const { ws, send } = await connect();
  await send("Runtime.enable");
  await sleep(500);

  const tabsBefore = await evaluate(
    send,
    "Array.from(document.querySelectorAll('.tab .tab-label')).map(t => t.textContent)",
  );

  // 独立临时文件，避免污染项目 fixtures
  const dir = mkdtempSync(path.join(os.tmpdir(), "mdwell-m5b-"));
  const target = path.join(dir, `forward-${Date.now()}.md`);
  writeFileSync(target, "# 单实例转发\n", "utf8");

  let exitCode = null;
  try {
    const res = spawnSync(exe, [target], { stdio: "ignore", timeout: 20000 });
    exitCode = res.status;

    let tabsAfter = [];
    for (let i = 0; i < 20; i++) {
      tabsAfter = await evaluate(
        send,
        "Array.from(document.querySelectorAll('.tab .tab-label')).map(t => t.textContent)",
      );
      if (tabsAfter.some((t) => t.includes(path.basename(target)))) break;
      await sleep(300);
    }

    const out = {
      exe,
      secondInstanceExit: exitCode,
      tabsBefore,
      tabsAfter,
      title: await evaluate(send, "document.querySelector('#doc-title')?.textContent ?? ''"),
      status: await evaluate(send, "document.querySelector('#status-left')?.textContent ?? ''"),
    };
    console.log(JSON.stringify(out, null, 2));

    const pass =
      exitCode === 0 &&
      tabsAfter.length === tabsBefore.length + 1 &&
      tabsAfter.some((t) => t.includes(path.basename(target))) &&
      out.title.includes(path.basename(target));

    ws.close();
    process.exit(pass ? 0 : 1);
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
