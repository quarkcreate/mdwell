// 生产版表格工具栏视觉验证：点击渲染表格 → 工具栏出现 → 截图
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PORT = process.env.CDP_PORT ?? "9333";
const BASE = `http://127.0.0.1:${PORT}`;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  const list = await (await fetch(`${BASE}/json/list`)).json();
  const page = list.find((t) => t.type === "page" && t.url.startsWith("http://tauri.localhost"));
  if (!page) throw new Error("未找到生产版页面");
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
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result?.value;
}

async function main() {
  const { ws, send } = await connect();
  await send("Runtime.enable");
  await send("Page.enable");
  await sleep(1500);

  // 渲染表格 widget 可能不在视口，先滚动到它
  await evaluate(
    send,
    `document.querySelector('.cm-md-table')?.scrollIntoView({ block: 'center' })`,
  );
  await sleep(600);
  const rect = await evaluate(
    send,
    `(() => { const el = document.querySelector('.cm-md-table'); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
  );
  if (!rect) throw new Error("表格 widget 未找到");

  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: rect.x, y: rect.y, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: rect.x, y: rect.y, button: "left", clickCount: 1 });
  await sleep(700);

  const state = await evaluate(
    send,
    `(() => {
      const t = document.querySelector('.cm-md-table-toolbar');
      return { exists: Boolean(t), hidden: t ? t.hidden : true,
               buttons: t ? Array.from(t.querySelectorAll('button')).map(b => b.textContent) : [],
               tableRendered: document.querySelectorAll('.cm-md-table').length };
    })()`,
  );
  const shot = await send("Page.captureScreenshot", { format: "png" });
  const shotPath = path.join(root, "fixtures", "table-toolbar-prod.png");
  writeFileSync(shotPath, Buffer.from(shot.data, "base64"));

  console.log(JSON.stringify({ ...state, screenshot: shotPath }, null, 2));
  ws.close();
  process.exit(state.exists && !state.hidden && state.buttons.length >= 9 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
