// 菜单栏 / 右键菜单 / 新建文档 / 插入表格 验证
import { writeFileSync } from "node:fs";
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
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description ?? ""));
  }
  return r.result?.value;
}

async function main() {
  const { ws, send } = await connect();
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.reload", { ignoreCache: true });
  await sleep(2000);
  for (let i = 0; i < 40; i++) {
    if (await evaluate(send, "Boolean(window.__mdwell)").catch(() => false)) break;
    await sleep(500);
  }

  const menuLabels = await evaluate(
    send,
    "Array.from(document.querySelectorAll('.menu-tab')).map(b => b.textContent)",
  );

  // 文件 > 新建
  const tabsBefore = await evaluate(send, "window.__mdwell.tabs().length");
  await evaluate(send, "document.querySelectorAll('.menu-tab')[0].click()");
  await sleep(250);
  const filePanel = await evaluate(
    send,
    `(() => {
      const p = document.querySelector('.menu-panel');
      return {
        visible: Boolean(p && !p.hidden),
        items: p ? Array.from(p.querySelectorAll('.menu-item span:first-child')).map(s => s.textContent) : [],
      };
    })()`,
  );
  await evaluate(
    send,
    `(() => {
      const p = document.querySelector('.menu-panel');
      const b = Array.from(p.querySelectorAll('.menu-item')).find(x => x.textContent.startsWith('新建'));
      b.click();
    })()`,
  );
  await sleep(500);
  const tabsAfterNew = await evaluate(send, "window.__mdwell.tabs().length");
  const activeIsNew = await evaluate(
    send,
    "Boolean(document.querySelector('.tab.tab-active')?.textContent?.includes('未命名'))",
  );

  // 段落 > 表格
  await evaluate(send, "document.querySelectorAll('.menu-tab')[2].click()");
  await sleep(250);
  const paragraphItems = await evaluate(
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
    `(() => ({
      docHasTable: window.__mdwell.getDoc().includes('| 列一 | 列二 |'),
      widget: Boolean(document.querySelector('.cm-md-table-edit')),
      cells: document.querySelectorAll('.cm-md-table .cm-md-cell').length,
      focusInCell: document.activeElement?.classList?.contains('cm-md-cell') ?? false,
    }))()`,
  );

  // 编辑区右键菜单
  const ctxInfo = await evaluate(
    send,
    `(() => {
      const content = document.querySelector('.cm-content');
      content.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300, button: 2 }));
      const m = document.querySelector('.ctx-menu');
      return {
        menu: Boolean(m),
        items: m ? Array.from(m.querySelectorAll('.ctx-item span:first-child')).map(s => s.textContent) : [],
      };
    })()`,
  );
  await evaluate(
    send,
    "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))",
  );
  await sleep(200);
  const ctxClosed = await evaluate(send, "!document.querySelector('.ctx-menu')");

  // 菜单 > 格式 > 加粗：新建文档，输入 hello，全选，加粗
  await evaluate(send, "window.__mdwell.newDoc()");
  await sleep(400);
  await evaluate(send, "window.__mdwell.insertAtCursor('hello')");
  await evaluate(send, "window.__mdwell.selectRange(0, 5)");
  await sleep(200);
  await evaluate(send, "document.querySelectorAll('.menu-tab')[3].click()");
  await sleep(250);
  await evaluate(
    send,
    `(() => {
      const b = Array.from(document.querySelectorAll('.menu-panel .menu-item'))
        .find(x => x.querySelector('span')?.textContent === '加粗');
      b.click();
    })()`,
  );
  await sleep(400);
  const boldDoc = await evaluate(send, "window.__mdwell.getDoc()");

  // Ctrl+N 快捷键
  const tabsBeforeShortcut = await evaluate(send, "window.__mdwell.tabs().length");
  await evaluate(
    send,
    "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true, cancelable: true }))",
  );
  await sleep(400);
  const tabsAfterShortcut = await evaluate(send, "window.__mdwell.tabs().length");
  const ctxClosedAfterShortcut = await evaluate(send, "!document.querySelector('.ctx-menu')");

  const shot = await send("Page.captureScreenshot", { format: "png" });
  const shotPath = path.join(root, "fixtures", "menu-verify.png");
  writeFileSync(shotPath, Buffer.from(shot.data, "base64"));

  const report = {
    menuLabels,
    filePanel,
    tabsBefore,
    tabsAfterNew,
    activeIsNew,
    paragraphItems,
    tableState,
    ctxInfo,
    boldDoc,
    tabsBeforeShortcut,
    tabsAfterShortcut,
    ctxClosed,
    ctxClosedAfterShortcut,
    screenshot: shotPath,
  };
  console.log(JSON.stringify(report, null, 2));

  const pass =
    menuLabels.length === 6 &&
    menuLabels.includes("文件") &&
    filePanel.visible &&
    filePanel.items.includes("新建") &&
    filePanel.items.includes("保存") &&
    tabsAfterNew === tabsBefore + 1 &&
    activeIsNew &&
    paragraphItems.includes("表格") &&
    tableState.docHasTable &&
    tableState.widget &&
    tableState.cells === 4 &&
    ctxInfo.menu &&
    ctxInfo.items.includes("插入表格") &&
    ctxInfo.items.includes("加粗") &&
    boldDoc.includes("**hello**") &&
    tabsAfterShortcut === tabsBeforeShortcut + 1 &&
    ctxClosed &&
    ctxClosedAfterShortcut;

  ws.close();
  process.exit(pass ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
