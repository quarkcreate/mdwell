// 生产版菜单冒烟：无 dev 钩子，纯 DOM 操作
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PORT = process.env.CDP_PORT ?? "9334";
const BASE = `http://127.0.0.1:${PORT}`;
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
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result?.value;
}

async function main() {
  const { ws, send } = await connect();
  await send("Runtime.enable");
  await sleep(2500);

  const menuLabels = await evaluate(
    send,
    "Array.from(document.querySelectorAll('.menu-tab')).map(b => b.textContent)",
  );

  const tabsBefore = await evaluate(send, "document.querySelectorAll('.tab').length");
  await evaluate(
    send,
    "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true, cancelable: true }))",
  );
  await sleep(500);
  const tabsAfter = await evaluate(send, "document.querySelectorAll('.tab').length");

  await evaluate(
    send,
    `(() => {
      const tab = Array.from(document.querySelectorAll('.menu-tab')).find(b => b.textContent === '段落');
      tab.click();
    })()`,
  );
  await sleep(250);
  const panelItems = await evaluate(
    send,
    "Array.from(document.querySelectorAll('.menu-panel .menu-item span:first-child')).map(s => s.textContent)",
  );
  await evaluate(
    send,
    `(() => {
      const b = Array.from(document.querySelectorAll('.menu-panel .menu-item'))
        .find(x => x.querySelector('span')?.textContent === '表格');
      b.click();
    })()`,
  );
  await sleep(1000);
  const tableState = await evaluate(
    send,
    `({
      widget: Boolean(document.querySelector('.cm-md-table-edit')),
      cells: document.querySelectorAll('.cm-md-table .cm-md-cell').length,
    })`,
  );

  const ctxInfo = await evaluate(
    send,
    `(() => {
      const content = document.querySelector('.cm-content');
      content.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300, button: 2 }));
      const m = document.querySelector('.ctx-menu');
      return { menu: Boolean(m), items: m ? Array.from(m.querySelectorAll('.ctx-item span:first-child')).map(s => s.textContent) : [] };
    })()`,
  );
  await evaluate(
    send,
    "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))",
  );

  const shot = await send("Page.captureScreenshot", { format: "png" });
  const shotPath = path.join(root, "fixtures", "prod-menu.png");
  writeFileSync(shotPath, Buffer.from(shot.data, "base64"));

  const report = { menuLabels, tabsBefore, tabsAfter, panelItems, tableState, ctxInfo, screenshot: shotPath };
  console.log(JSON.stringify(report, null, 2));

  const pass =
    menuLabels.length === 6 &&
    tabsAfter === tabsBefore + 1 &&
    panelItems.includes("表格") &&
    tableState.widget &&
    tableState.cells === 4 &&
    ctxInfo.menu &&
    ctxInfo.items.includes("插入表格");

  ws.close();
  process.exit(pass ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
