// M2 诊断：dump 模型 span 与 DOM 渲染状态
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

async function main() {
  const { ws, send } = await connect();
  await send("Runtime.enable");
  for (let i = 0; i < 40; i++) {
    if (await evaluate(send, "Boolean(window.__mdwell?.model)").catch(() => false)) break;
    await sleep(500);
  }
  const golden = path.join(root, "fixtures", "sample.md");
  await evaluate(send, "window.__mdwell.state().dirty = false");
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(golden)})`);
  await sleep(1500);
  await evaluate(send, "window.__mdwell.setCursor(1)");
  await sleep(500);

  const diag = await evaluate(
    send,
    `(() => {
      const m = window.__mdwell.model();
      const sel = window.__mdwell.selection();
      const headings = m.blocks.filter(b => b.kind === 'heading').map(b => ({
        lvl: b.headingLevel, from: b.from, to: b.to, lineFrom: b.lineFrom,
        markers: b.markerRanges, content: [b.contentFrom, b.contentTo],
      }));
      const lists = m.blocks.filter(b => b.kind === 'listItem').map(b => ({
        from: b.from, to: b.to, ordered: b.listOrdered, task: b.taskChecked, markers: b.markerRanges,
      }));
      const mathBlocks = m.blocks.filter(b => b.kind === 'mathBlock').map(b => ({
        from: b.from, to: b.to, mathIndex: b.mathIndex, content: [b.contentFrom, b.contentTo],
      }));
      const headingLines = [...document.querySelectorAll('.cm-line.cm-md-line-heading')].map(el => el.textContent);
      const lineTexts = [...document.querySelectorAll('.cm-line')].slice(-8).map(el => el.textContent);
      return { sel, headings, lists, mathModel: m.mathBlocks, mathBlocks,
               mathDom: document.querySelectorAll('.cm-md-block-math').length,
               katexDom: document.querySelectorAll('.katex').length,
               lineTexts,
               headingLines,
               docHead: window.__mdwell.getDoc().slice(0, 80) };
    })()`,
  );
  console.log(JSON.stringify(diag, null, 2));
  ws.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
