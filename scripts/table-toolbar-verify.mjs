// 表格浮动工具栏验证：插入行/列、对齐、删除列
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
  const r = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result?.value;
}

function tableInfo(doc) {
  if (typeof doc !== "string") return { rows: 0, headerCols: 0, delim: "", region: [], error: "no doc" };
  const lines = doc.split("\n");
  const start = lines.findIndex((l) => l.includes("列一"));
  if (start < 0) {
    return { rows: 0, headerCols: 0, delim: "", region: [], error: "header not found", head: doc.slice(0, 120) };
  }
  const region = [];
  for (let i = start; i < lines.length && lines[i].trim().startsWith("|"); i++) {
    region.push(lines[i]);
  }
  const cols = (line) =>
    line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").length;
  return {
    rows: region.length,
    headerCols: region[0] ? cols(region[0]) : 0,
    delim: region[1] ?? "",
    region,
  };
}

async function main() {
  const { ws, send } = await connect();
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.reload", { ignoreCache: true });
  await sleep(1800);
  for (let i = 0; i < 40; i++) {
    if (await evaluate(send, "Boolean(window.__mdwell)").catch(() => false)) break;
    await sleep(500);
  }

  const testFile = path.join(root, "fixtures", "table-toolbar-test.md");
  copyFileSync(path.join(root, "fixtures", "sample.md"), testFile);
  await evaluate(send, "window.__mdwell.state().dirty = false");
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(testFile)})`);
  await sleep(900);

  const toolbar0 = await evaluate(
    send,
    `(() => {
      const t = document.querySelector('.cm-md-table-toolbar');
      return { exists: Boolean(t), hidden: t ? t.hidden : null, buttons: t ? t.querySelectorAll('button').length : 0 };
    })()`,
  );
  console.log("toolbar@startup:", JSON.stringify(toolbar0));

  const pos = await evaluate(send, "window.__mdwell.getDoc().indexOf('| 列一')");
  await evaluate(send, `window.__mdwell.setCursor(${pos + 3})`);
  await sleep(500);

  const toolbar = await evaluate(
    send,
    `(() => {
      const t = document.querySelector('.cm-md-table-toolbar');
      return {
        exists: Boolean(t),
        hidden: t ? t.hidden : true,
        buttons: t ? Array.from(t.querySelectorAll('button')).map(b => b.textContent) : [],
        modelKinds: window.__mdwell.model().blocks.map(b => b.kind),
      };
    })()`,
  );
  console.log("toolbar@table:", JSON.stringify(toolbar));

  const before = tableInfo(await evaluate(send, "window.__mdwell.getDoc()"));

  // 点「↓ 行」
  await evaluate(send, `document.querySelectorAll('.cm-md-table-toolbar button')[1].click()`);
  await sleep(500);
  const afterRow = tableInfo(await evaluate(send, "window.__mdwell.getDoc()"));

  // 点「→ 列」
  await evaluate(send, `document.querySelectorAll('.cm-md-table-toolbar button')[4].click()`);
  await sleep(500);
  const afterCol = tableInfo(await evaluate(send, "window.__mdwell.getDoc()"));

  // 点「中」
  await evaluate(send, `document.querySelectorAll('.cm-md-table-toolbar button')[7].click()`);
  await sleep(500);
  const afterAlign = tableInfo(await evaluate(send, "window.__mdwell.getDoc()"));

  // 点「删列」（把光标移到第 2 列上，删除中间的空列，回到 2 列）
  await evaluate(send, "window.__mdwell.setCursor(window.__mdwell.getDoc().indexOf('列二') + 1)");
  await sleep(300);
  await evaluate(send, `document.querySelectorAll('.cm-md-table-toolbar button')[5].click()`);
  await sleep(500);
  const afterDelCol = tableInfo(await evaluate(send, "window.__mdwell.getDoc()"));

  const shot = await send("Page.captureScreenshot", { format: "png" });
  const shotPath = path.join(root, "fixtures", "table-toolbar.png");
  writeFileSync(shotPath, Buffer.from(shot.data, "base64"));

  const report = {
    toolbar,
    before,
    afterRow,
    afterCol,
    afterAlign,
    afterDelCol,
    screenshot: shotPath,
  };
  console.log(JSON.stringify(report, null, 2));

  const pass =
    toolbar.exists &&
    !toolbar.hidden &&
    toolbar.buttons.length >= 9 &&
    before.rows === 3 &&
    afterRow.rows === 4 &&
    afterCol.headerCols === 3 &&
    afterAlign.delim.includes(":---:") &&
    afterDelCol.headerCols === 2;

  ws.close();
  process.exit(pass ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
