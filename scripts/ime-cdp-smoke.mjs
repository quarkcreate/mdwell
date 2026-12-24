// IME 门禁 POC 的 CDP 自动冒烟
// 前置：Tauri dev 以 WebView2 远程调试启动：
//   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222"
//   npm run dev
// 然后：node scripts/ime-cdp-smoke.mjs
//
// 说明：CDP 只覆盖 DOM/JS 层，不能替代微软拼音的人工 TSF 实测。

const PORT = process.env.CDP_PORT ?? "9222";
const BASE = `http://127.0.0.1:${PORT}`;
const APP_URL = "http://localhost:1420";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function listTargets() {
  const res = await fetch(`${BASE}/json/list`);
  if (!res.ok) throw new Error(`CDP /json/list 返回 ${res.status}`);
  return res.json();
}

function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();

  ws.addEventListener("message", (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  const ready = new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", (e) => reject(e), { once: true });
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });

  return { ws, ready, send };
}

async function evalJS(send, expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true });
  return r.result?.value;
}

async function main() {
  const targets = await listTargets();
  const page = targets.find((t) => t.type === "page" && t.url.startsWith(APP_URL));
  if (!page) {
    throw new Error("未找到 localhost:1420 页面——请先以 remote-debugging-port=9222 启动 Tauri dev");
  }

  const { ws, ready, send } = connect(page.webSocketDebuggerUrl);
  await ready;
  await send("Page.enable");
  await send("Runtime.enable");

  const results = [];
  let failed = 0;
  const check = (name, ok, detail) => {
    results.push(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
    if (!ok) failed++;
  };

  await send("Page.navigate", { url: `${APP_URL}/?poc=ime` });
  await sleep(1800);

  // ── CM6 ──
  await evalJS(send, `document.querySelector('.cm-content')?.focus()`);
  await sleep(200);
  await send("Input.imeSetComposition", { text: "nihao", selectionStart: 0, selectionEnd: 5 });
  await sleep(120);
  await send("Input.imeSetComposition", { text: "你好", selectionStart: 0, selectionEnd: 2 });
  await sleep(120);
  await send("Input.insertText", { text: "你好，世界。" });
  await sleep(400);
  const cmText = await evalJS(send, `document.querySelector('.cm-content')?.innerText ?? ""`);
  check("CM6 组合输入提交", cmText.includes("你好，世界。"), JSON.stringify((cmText || "").slice(0, 60)));

  // ── textarea 对照 ──
  await evalJS(send, `document.querySelector('#poc-ta')?.focus()`);
  await sleep(150);
  await send("Input.imeSetComposition", { text: "ceshi", selectionStart: 0, selectionEnd: 5 });
  await sleep(100);
  await send("Input.imeSetComposition", { text: "测试", selectionStart: 0, selectionEnd: 2 });
  await sleep(100);
  await send("Input.insertText", { text: "测试文本" });
  await sleep(300);
  const taText = await evalJS(send, `document.querySelector('#poc-ta')?.value ?? ""`);
  check("textarea 组合输入提交", taText.includes("测试文本"), JSON.stringify((taText || "").slice(0, 60)));

  console.log(results.join("\n"));
  ws.close();
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
