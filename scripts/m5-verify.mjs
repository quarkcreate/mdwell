// M5 生产版验证：工具栏/编辑器/标签渲染 + 启动参数打开文件 + 截图
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PORT = process.env.CDP_PORT ?? "9333";
const BASE = `http://127.0.0.1:${PORT}`;
const APP_URL = "http://tauri.localhost";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  const list = await (await fetch(`${BASE}/json/list`)).json();
  const page = list.find(
    (t) => t.type === "page" && (t.url.startsWith("http://tauri.localhost") || t.url.startsWith("http://localhost:1420")),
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
  const r = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result?.value;
}

async function main() {
  const { ws, send } = await connect();
  await send("Runtime.enable");
  await send("Page.enable");
  await sleep(2500);

  const out = await evaluate(
    send,
    `(() => ({
      url: location.href,
      hasEditor: Boolean(document.querySelector('.cm-editor')),
      toolbarButtons: document.querySelectorAll('.toolbar button').length,
      menuTabs: document.querySelectorAll('.menu-tab').length,
      tabs: document.querySelectorAll('.tab').length,
      docTitle: document.querySelector('#doc-title')?.textContent ?? '',
      statusLeft: document.querySelector('#status-left')?.textContent ?? '',
      sidebarOutline: document.querySelectorAll('#outline .outline-item').length,
      tableWidget: document.querySelectorAll('.cm-md-table-edit').length,
      tableCells: document.querySelectorAll('.cm-md-table .cm-md-cell').length,
      devHook: Boolean(window.__mdwell),
    }))()`,
  );
  const shot = await send("Page.captureScreenshot", { format: "png" });
  const shotPath = path.join(root, "fixtures", "m5-screenshot.png");
  writeFileSync(shotPath, Buffer.from(shot.data, "base64"));

  const pass =
    out.hasEditor &&
    out.toolbarButtons >= 6 &&
    out.menuTabs === 6 &&
    out.tabs >= 1 &&
    out.docTitle.includes("sample.md") &&
    out.tableCells >= 4 &&
    !out.devHook;

  console.log(JSON.stringify({ ...out, screenshot: shotPath, pass }, null, 2));
  ws.close();
  process.exit(pass ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
