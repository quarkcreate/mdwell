// M4 验证：多标签、文件树、图片落盘+插入、HTML 导出（真实落盘）
import { copyFileSync, existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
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
    throw new Error(r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description ?? ""));
  }
  return r.result?.value;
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

  const golden = path.join(root, "fixtures", "sample.md");
  const utf8 = path.join(root, "fixtures", "utf8-lf.md");
  // 用副本测试，避免自动保存污染黄金文件
  const testDoc = path.join(root, "fixtures", "m4-doc.md");
  copyFileSync(golden, testDoc);

  // ── 多标签 ──
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(testDoc)})`);
  await sleep(700);
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(utf8)})`);
  await sleep(700);
  const tabState1 = await evaluate(send, "({ count: window.__mdwell.tabs().length, active: window.__mdwell.activeId() })");
  const tabsList = await evaluate(send, "window.__mdwell.tabs()");
  const testId = tabsList.find((t) => t.path === testDoc)?.id;
  await evaluate(send, `window.__mdwell.activateTab(${testId})`);
  await sleep(600);
  const docIsGolden = await evaluate(send, "window.__mdwell.getDoc().includes('一级标题')");

  // ── 文件树 ──
  await evaluate(send, `window.__mdwell.openFolder(${JSON.stringify(path.join(root, "fixtures"))})`);
  await sleep(900);
  const treeCounts = await evaluate(
    send,
    `({ dirs: document.querySelectorAll('.tree-dir').length, files: document.querySelectorAll('.tree-file').length })`,
  );

  // ── 图片：复制 + 插入（光标移到文末，避免破坏标题结构）──
  await evaluate(send, "window.__mdwell.setCursor(window.__mdwell.docLength())");
  await sleep(200);
  const demo = path.join(root, "fixtures", "demo.png");
  const insertResult = await evaluate(
    send,
    `window.__mdwell.insertImageFromPath(${JSON.stringify(demo)})`,
  );
  await sleep(600);
  const savedRel = typeof insertResult === "string" ? insertResult : (insertResult?.relativePath ?? "");
  const docHasImage = Boolean(savedRel) && (await evaluate(send, `window.__mdwell.getDoc().includes(${JSON.stringify(savedRel)})`));
  const assetsDir = path.join(root, "fixtures", "assets");
  const assetFiles = existsSync(assetsDir) ? readdirSync(assetsDir).filter((f) => f.endsWith(".png")) : [];
  const insertedAssetExists = Boolean(savedRel) && existsSync(path.join(root, "fixtures", savedRel));

  // ── HTML 导出（真实落盘到系统临时目录，再校验内容）──
  const tmpHtml = path.join(os.tmpdir(), `mdwell-m4-${Date.now()}.html`);
  const exportBytes = await evaluate(send, `window.__mdwell.exportHtmlToFile(${JSON.stringify(tmpHtml)})`);
  const exportedHtml = existsSync(tmpHtml) ? readFileSync(tmpHtml, "utf8") : "";
  try {
    unlinkSync(tmpHtml);
  } catch {
    /* ignore */
  }
  const exportHas = {
    fileWritten: exportBytes > 0 && exportedHtml.length > 0,
    h1: exportedHtml.includes("<h1"),
    katex: exportedHtml.includes("katex"),
    imageTag: exportedHtml.includes("<img"),
  };

  // 清理测试副本（关闭标签避免自动保存写回）
  await evaluate(send, "window.__mdwell.state().dirty = false");
  try {
    unlinkSync(testDoc);
  } catch {
    /* ignore */
  }

  const shot = await send("Page.captureScreenshot", { format: "png" });
  const shotPath = path.join(root, "fixtures", "m4-screenshot.png");
  writeFileSync(shotPath, Buffer.from(shot.data, "base64"));

  const report = {
    tabs: tabState1,
    docIsGolden,
    treeCounts,
    insertResult,
    docHasImage,
    insertedAssetExists,
    assetFiles,
    exportHas,
    screenshot: shotPath,
  };
  console.log(JSON.stringify(report, null, 2));

  const pass =
    tabState1.count >= 2 &&
    docIsGolden &&
    treeCounts.dirs >= 1 &&
    treeCounts.files >= 1 &&
    docHasImage &&
    insertedAssetExists &&
    exportHas.fileWritten &&
    exportHas.h1 &&
    exportHas.katex &&
    exportHas.imageTag;

  ws.close();
  process.exit(pass ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
