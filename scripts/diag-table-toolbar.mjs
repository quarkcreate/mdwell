// 诊断表格工具栏元素在打开文件后的生命周期
import { copyFileSync } from "node:fs";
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
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return { __error: r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description ?? "") };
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
  await evaluate(
    send,
    `(() => { window.__errs = []; const oe = console.error; console.error = (...a) => { window.__errs.push(a.map(x => x && x.stack ? x.stack : String(x)).join(' ')); oe(...a); }; })()`,
  );

  const testFile = path.join(root, "fixtures", "table-diag.md");
  copyFileSync(path.join(root, "fixtures", "sample.md"), testFile);

  const snap = () =>
    evaluate(
      send,
      `(() => { const t = document.querySelector('.cm-md-table-toolbar'); return { exists: Boolean(t), hidden: t ? t.hidden : null }; })()`,
    );

  console.log("startup:", JSON.stringify(await snap()));
  await evaluate(send, "window.__mdwell.state().dirty = false");
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(testFile)})`);
  await sleep(900);
  console.log("after open:", JSON.stringify(await snap()));

  const pos = await evaluate(send, "window.__mdwell.getDoc().indexOf('| 列一')");
  console.log("table pos:", pos);
  await evaluate(send, `window.__mdwell.setCursor(${pos + 3})`);
  await sleep(600);
  console.log("after cursor:", JSON.stringify(await snap()));
  console.log("errs:", JSON.stringify(await evaluate(send, "window.__errs")));
  console.log("console:", JSON.stringify(await evaluate(send, "window.__mdwell?.model().blocks.filter(b=>b.kind==='table')")));

  ws.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
