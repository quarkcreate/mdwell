// 诊断：光标进入粗体时的装饰与模型状态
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
  await evaluate(
    send,
    `(() => {
      window.__errs = [];
      const oe = console.error;
      console.error = (...a) => { window.__errs.push(a.map(x => x && x.stack ? x.stack : String(x)).join(' ')); oe(...a); };
    })()`,
  );

  const golden = path.join(root, "fixtures", "sample.md");
  await evaluate(send, "window.__mdwell.state().dirty = false");
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(golden)})`);
  await sleep(1500);

  const before = await evaluate(
    send,
    `({
      markers: document.querySelectorAll('.cm-md-marker').length,
      blocks: window.__mdwell.blockDecos(),
      inlines: window.__mdwell.model().inlines.length,
      rev: window.__mdwell.model().revision,
    })`,
  );

  const pos = await evaluate(send, "window.__mdwell.getDoc().indexOf('粗体')");
  await evaluate(send, `window.__mdwell.setCursor(${pos})`);
  await sleep(600);

  const after = await evaluate(
    send,
    `({
      errs: window.__errs,
      sel: window.__mdwell.selection(),
      markers: document.querySelectorAll('.cm-md-marker').length,
      blocks: window.__mdwell.blockDecos(),
      inlines: window.__mdwell.model().inlines.length,
      rev: window.__mdwell.model().revision,
      strongSpans: window.__mdwell.model().inlines.filter(i => i.kind === 'strong').map(i => ({from:i.from,to:i.to,cf:i.contentFrom,ct:i.contentTo,m:i.markerRanges})),
      text: (document.querySelector('.cm-content')?.innerText ?? '').slice(0, 100),
    })`,
  );
  console.log("before:", JSON.stringify(before));
  console.log("after:", JSON.stringify(after, null, 2));
  ws.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
