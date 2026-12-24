// 快速验证 mermaid 渲染与专注/打字机开关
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
    if (await evaluate(send, "Boolean(window.__mdwell)").catch(() => false)) break;
    await sleep(500);
  }

  const mermaidDoc = path.join(root, "fixtures", "mermaid-test.md");
  writeFileSync(
    mermaidDoc,
    "# Mermaid 测试\n\n```mermaid\ngraph TD\n  A[开始] --> B{判断}\n  B -->|是| C[结束]\n```\n",
  );

  await evaluate(send, "window.__mdwell.state().dirty = false");
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(mermaidDoc)})`);
  await sleep(2500);
  const out = await evaluate(
    send,
    `(() => {
      const m = window.__mdwell.model();
      return {
        blockKinds: m.blocks.map(b => ({ kind: b.kind, lang: b.codeLang, from: b.from, to: b.to })),
        mermaidBlocks: document.querySelectorAll('.cm-md-mermaid').length,
        rendered: document.querySelectorAll('.cm-md-mermaid-rendered').length,
        hasSvg: Boolean(document.querySelector('.cm-md-mermaid svg')),
        errors: Array.from(document.querySelectorAll('.cm-md-mermaid-error')).map(e => e.textContent),
        focusModeClass: document.querySelector('#app-root')?.classList.contains('focus-mode'),
      };
    })()`,
  );
  console.log(JSON.stringify(out, null, 2));
  ws.close();
  process.exit(out.hasSvg ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
