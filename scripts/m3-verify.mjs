// M3 验证：自动保存 + 截图
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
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
  if (r.exceptionDetails) {
    throw new Error(
      r.exceptionDetails.text +
        " " +
        (r.exceptionDetails.exception?.description ?? ""),
    );
  }
  return r.result?.value;
}

async function main() {
  const { ws, send } = await connect();
  await send("Runtime.enable");
  await send("Page.enable");
  // 强制重载，确保拿到最新的 dev 钩子
  await send("Page.reload", { ignoreCache: true });
  await sleep(1800);
  for (let i = 0; i < 40; i++) {
    if (await evaluate(send, "Boolean(window.__mdwell)").catch(() => false)) break;
    await sleep(500);
  }
  const hookReady = await evaluate(
    send,
    "({ hasType: typeof window.__mdwell?.type === 'function' })",
  );

  // ── 自动保存 ──
  const src = path.join(root, "fixtures", "utf8-lf.md");
  const testFile = path.join(root, "fixtures", "autosave-test.md");
  copyFileSync(src, testFile);
  await evaluate(send, "window.__mdwell.state().dirty = false");
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(testFile)})`);
  await sleep(800);

  // 点击编辑区获取焦点（CDP 注入的输入需要真实焦点）
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: 800,
    y: 300,
    button: "left",
    clickCount: 1,
  });
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: 800,
    y: 300,
    button: "left",
    clickCount: 1,
  });
  await sleep(300);
  const activeEl = await evaluate(
    send,
    "(() => ({ tag: document.activeElement?.tagName, cls: document.activeElement?.className }))()",
  );
  await evaluate(send, "window.__mdwell.setCursor(window.__mdwell.docLength())");
  await sleep(200);
  const preState = await evaluate(
    send,
    `(() => {
      const m = window.__mdwell.model();
      const all = [];
      for (const b of m.blocks) {
        all.push(b.from, b.to, ...b.markerRanges.map(r => r.to));
        if (b.contentFrom != null) all.push(b.contentFrom);
        if (b.contentTo != null) all.push(b.contentTo);
      }
      for (const i of m.inlines) {
        all.push(i.from, i.to, i.contentFrom, i.contentTo, ...i.markerRanges.map(r => r.to));
      }
      for (const h of m.outline) all.push(h.from);
      for (const o of [...m.tables, ...m.mathBlocks, ...m.images]) all.push(o.from, o.to);
      return { len: window.__mdwell.docLength(), rev: m.revision, blocks: m.blocks.length, inlines: m.inlines.length, maxPos: all.length ? Math.max(...all) : 0 };
    })()`,
  );
  let typeError = null;
  try {
    await evaluate(send, "window.__mdwell.type('\\n自动保存测试行\\n')");
  } catch (e) {
    typeError = String(e.message).slice(0, 300);
  }
  await sleep(300);
  const docHasText = await evaluate(
    send,
    "window.__mdwell.getDoc().includes('自动保存测试行')",
  );
  const dirtyAfterType = await evaluate(
    send,
    "JSON.parse(JSON.stringify(window.__mdwell.state())).dirty",
  );
  await sleep(2500);

  const fileText = readFileSync(testFile, "utf8");
  const stateAfter = await evaluate(send, "JSON.parse(JSON.stringify(window.__mdwell.state()))");
  const autoSaved = fileText.includes("自动保存测试行");
  const dirtyCleared = stateAfter.dirty === false;

  // ── 截图（golden 表格/公式区）──
  const golden = path.join(root, "fixtures", "sample.md");
  await evaluate(send, "window.__mdwell.state().dirty = false");
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(golden)})`);
  await sleep(1200);
  const tableFrom = await evaluate(
    send,
    "(() => { const b = window.__mdwell.model().blocks.find(x => x.kind === 'table'); return b ? b.from : -1; })()",
  );
  await evaluate(send, "window.__mdwell.setCursor(1)");
  await evaluate(send, `window.__mdwell.scrollTo(${tableFrom})`);
  await sleep(900);
  const shot = await send("Page.captureScreenshot", { format: "png" });
  const shotPath = path.join(root, "fixtures", "m3-screenshot.png");
  writeFileSync(shotPath, Buffer.from(shot.data, "base64"));

  // 清理测试文件
  try {
    const { unlinkSync } = await import("node:fs");
    unlinkSync(testFile);
  } catch {
    /* ignore */
  }

  const report = { autoSaved, dirtyCleared, docHasText, dirtyAfterType, activeEl, hookReady, preState, typeError, screenshot: shotPath };
  console.log(JSON.stringify(report, null, 2));
  ws.close();
  process.exit(autoSaved && dirtyCleared ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
