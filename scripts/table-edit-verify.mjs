// 可编辑表格验证：格子输入回写、焦点保留、右上角菜单增删行
import { copyFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PORT = process.env.CDP_PORT ?? "9333";
const BASE = `http://127.0.0.1:${PORT}`;
const APP_URL = "http://localhost:1420";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  const list = await (await fetch(`${BASE}/json/list`)).json();
  const page = list.find((t) => t.type === "page" && t.url.startsWith(APP_URL));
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
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description ?? ""));
  return r.result?.value;
}

async function main() {
  const { ws, send } = await connect();
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.reload", { ignoreCache: true });
  await sleep(1800);
  for (let i = 0; i < 40; i++) {
    if (await evaluate(send, "Boolean(window.__mdwell)")) break;
    await sleep(500);
  }

  const testFile = path.join(root, "fixtures", `table-edit-test-${Date.now()}.md`);
  copyFileSync(path.join(root, "fixtures", "table-simple.md"), testFile);
  await evaluate(send, "window.__mdwell.state().dirty = false");
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(testFile)})`);
  await sleep(900);

  const initial = await evaluate(
    send,
    `(() => {
      const w = document.querySelector('.cm-md-table-edit');
      return {
        widget: Boolean(w),
        cells: document.querySelectorAll('.cm-md-table .cm-md-cell').length,
        bodyRows: document.querySelectorAll('.cm-md-table tbody tr').length,
        borders: w ? getComputedStyle(w.querySelector('th')).borderTopWidth : null,
      };
    })()`,
  );

  // 在第一个数据格（A）里追加 X 并触发 input
  await evaluate(
    send,
    `(() => {
      const cells = document.querySelectorAll('.cm-md-table .cm-md-cell');
      const cell = cells[2];
      cell.focus();
      cell.textContent = (cell.textContent ?? '') + 'X';
      cell.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'X' }));
    })()`,
  );
  await sleep(800);
  const afterType = await evaluate(
    send,
    `(() => {
      const w = document.querySelector('.cm-md-table-edit');
      return {
        widgetAlive: Boolean(w),
        focusInCell: document.activeElement?.classList?.contains('cm-md-cell') ?? false,
        docHasAX: window.__mdwell.getDoc().includes('AX'),
        cells: document.querySelectorAll('.cm-md-table .cm-md-cell').length,
      };
    })()`,
  );

  // 右上角菜单：下方插入行
  await evaluate(send, `document.querySelector('.cm-md-table-corner').click()`);
  await sleep(300);
  const menuInfo = await evaluate(
    send,
    `(() => {
      const m = document.querySelector('.cm-md-table-menu');
      return { menu: Boolean(m), items: m ? Array.from(m.querySelectorAll('button')).map(b => b.textContent) : [] };
    })()`,
  );
  await evaluate(
    send,
    `(() => {
      const m = document.querySelector('.cm-md-table-menu');
      const b = Array.from(m.querySelectorAll('button')).find(x => x.textContent === '下方插入行');
      b.click();
    })()`,
  );
  await sleep(600);
  const afterInsertRow = await evaluate(
    send,
    `(() => ({
      bodyRows: document.querySelectorAll('.cm-md-table tbody tr').length,
      tableLines: window.__mdwell.getDoc().split('\\n').filter(l => l.trim().startsWith('|')).length,
      widgetAlive: Boolean(document.querySelector('.cm-md-table-edit')),
    }))()`,
  );

  const shot = await send("Page.captureScreenshot", { format: "png" });
  const shotPath = path.join(root, "fixtures", "table-edit.png");
  writeFileSync(shotPath, Buffer.from(shot.data, "base64"));

  const report = { initial, afterType, menuInfo, afterInsertRow, screenshot: shotPath };
  console.log(JSON.stringify(report, null, 2));

  const pass =
    initial.widget &&
    initial.cells === 4 &&
    initial.bodyRows === 1 &&
    afterType.widgetAlive &&
    afterType.focusInCell &&
    afterType.docHasAX &&
    menuInfo.menu &&
    menuInfo.items.includes("下方插入行") &&
    afterInsertRow.bodyRows === 2 &&
    afterInsertRow.widgetAlive;

  ws.close();
  process.exit(pass ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
