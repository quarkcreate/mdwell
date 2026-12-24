// 诊断表格模型与块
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
  return r.result?.value;
}

async function main() {
  const { ws, send } = await connect();
  await send("Runtime.enable");
  for (let i = 0; i < 40; i++) {
    if (await evaluate(send, "Boolean(window.__mdwell)").catch(() => false)) break;
    await sleep(500);
  }
  const golden = path.join(root, "fixtures", "sample.md");
  await evaluate(send, "window.__mdwell.state().dirty = false");
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(golden)})`);
  await sleep(1600);
  const out = await evaluate(
    send,
    `(() => {
      const m = window.__mdwell.model();
      return {
        blocks: m.blocks.filter(b => b.kind === 'table').map(b => ({from:b.from,to:b.to,ti:b.tableIndex})),
        tables: m.tables,
        blockDecos: window.__mdwell.blockDecos(),
        tableDom: document.querySelectorAll('.cm-md-table').length,
      };
    })()`,
  );
  console.log("before scroll:", JSON.stringify(out));

  const tableFrom = out.blocks[0]?.from ?? -1;
  await evaluate(send, "window.__mdwell.setCursor(1)");
  await sleep(300);
  await evaluate(send, "window.__mdwell.scrollTo(0)");
  await evaluate(send, `window.__mdwell.scrollTo(${tableFrom})`);
  await sleep(900);
  const after = await evaluate(
    send,
    `(() => ({
      sel: window.__mdwell.selection(),
      blockDecos: window.__mdwell.blockDecos(),
      tableDom: document.querySelectorAll('.cm-md-table').length,
      scrollTop: document.querySelector('.cm-scroller')?.scrollTop,
      renderedLines: document.querySelectorAll('.cm-line').length,
      lineTexts: [...document.querySelectorAll('.cm-line')].map(el => el.textContent).slice(20, 36),
    }))()`,
  );
  console.log("after scroll:", JSON.stringify(after, null, 2));
  ws.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
