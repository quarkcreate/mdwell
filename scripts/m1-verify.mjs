// M1 验证：编码往返（打开→保存→外部比对 SHA）+ 冲突检测
// 前置：Tauri dev 以 CDP 9333 运行；fixtures 已生成
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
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
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.text + " " + JSON.stringify(r.exceptionDetails.exception?.description ?? ""));
  }
  return r.result?.value;
}

const sha256 = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

async function main() {
  const { ws, send } = await connect();
  await send("Runtime.enable");

  // 等待 dev 钩子
  for (let i = 0; i < 60; i++) {
    const ok = await evaluate(send, "Boolean(window.__mdwell)").catch(() => false);
    if (ok) break;
    await sleep(500);
  }

  const files = ["utf8-lf.md", "utf8-bom-crlf.md", "gb18030.md", "utf16le-bom.md"];
  const results = [];

  for (const name of files) {
    const full = path.join(root, "fixtures", name);
    const before = sha256(full);
    await evaluate(send, "window.__mdwell.state().dirty = false");
    await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(full)})`);
    await sleep(500);
    const st = await evaluate(send, "JSON.parse(JSON.stringify(window.__mdwell.state()))");
    const doc = await evaluate(send, "window.__mdwell.getDoc()");
    await evaluate(send, "window.__mdwell.save(false)");
    await sleep(700);
    const msg = await evaluate(send, "document.querySelector('#status-msg')?.textContent ?? ''");
    const after = sha256(full);
    results.push({
      file: name,
      detected: { encoding: st.encoding, eol: st.eol, bom: st.bom },
      contentHasChinese: typeof doc === "string" && doc.includes("中文"),
      shaUnchanged: before === after,
      saveMessage: msg,
    });
  }

  // 冲突检测：打开 → 外部修改 → 保存应报 conflict 且不覆盖
  const conflictFile = path.join(root, "fixtures", "utf8-lf.md");
  const originalBytes = readFileSync(conflictFile);
  await evaluate(send, "window.__mdwell.state().dirty = false");
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(conflictFile)})`);
  await sleep(400);
  appendFileSync(conflictFile, "\n外部追加的一行\n", "utf8");
  const hashAfterExternal = sha256(conflictFile);
  await evaluate(send, "window.__mdwell.save(false)");
  await sleep(600);
  const conflictMsg = await evaluate(send, "document.querySelector('#status-msg')?.textContent ?? ''");
  const hashAfterSave = sha256(conflictFile);
  // 恢复原文件，避免逐次回归污染 fixture
  writeFileSync(conflictFile, originalBytes);
  results.push({
    file: "utf8-lf.md (conflict)",
    conflictDetected: conflictMsg.includes("外部修改"),
    fileUntouched: hashAfterExternal === hashAfterSave,
    saveMessage: conflictMsg,
  });

  console.log(JSON.stringify(results, null, 2));
  ws.close();

  const failed = results.filter(
    (r) =>
      (r.shaUnchanged === false) ||
      (r.contentHasChinese === false) ||
      (r.conflictDetected === false) ||
      (r.fileUntouched === false),
  );
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
