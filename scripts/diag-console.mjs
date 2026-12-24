// 捕获 live preview 重建过程中的页面错误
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
      window.addEventListener('error', e => window.__errs.push('window.onerror: ' + e.message));
    })()`,
  );
  const golden = path.join(root, "fixtures", "sample.md");
  await evaluate(send, "window.__mdwell.state().dirty = false");
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(golden)})`);
  await sleep(1500);
  const mathFrom = await evaluate(
    send,
    "(() => { const b = window.__mdwell.model().blocks.find(x => x.kind === 'mathBlock'); return b ? b.from : -1; })()",
  );
  const blockDecosBefore = await evaluate(send, "window.__mdwell.blockDecos()");
  await evaluate(send, `window.__mdwell.setCursor(1)`);
  await sleep(300);
  await evaluate(send, `window.__mdwell.scrollTo(${mathFrom + 5})`);
  await sleep(1000);
  const out = await evaluate(
    send,
    `({
      errs: window.__errs,
      blockDecos: window.__mdwell.blockDecos(),
      blockMath: document.querySelectorAll('.cm-md-block-math').length,
      katex: document.querySelectorAll('.katex').length,
      tail: [...document.querySelectorAll('.cm-line')].slice(-8).map(el => el.textContent),
    })`,
  );
  console.log("blockDecosBefore:", blockDecosBefore);
  console.log(JSON.stringify(out, null, 2));
  ws.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
