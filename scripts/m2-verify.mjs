// M2 验证：live preview 渲染元素 + 语法标记隐藏/还原 + 截图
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
  await send("Page.enable");

  for (let i = 0; i < 60; i++) {
    if (await evaluate(send, "Boolean(window.__mdwell)").catch(() => false)) break;
    await sleep(500);
  }

  const golden = path.join(root, "fixtures", "sample.md");
  await evaluate(send, "window.__mdwell.state().dirty = false");
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(golden)})`);
  await sleep(1800);

  // 光标移到文首标题内（块公式与行内元素均处于非活动态）
  await evaluate(send, "window.__mdwell.setCursor(1)");
  await sleep(600);

  const counts = await evaluate(
    send,
    `(() => {
      const q = (s) => document.querySelectorAll(s).length;
      return {
        headingLines: q('.cm-md-line-heading'),
        h1: q('.cm-md-line-heading.cm-md-h1'),
        strong: q('.cm-md-strong'),
        em: q('.cm-md-em'),
        strike: q('.cm-md-strike'),
        code: q('.cm-md-code'),
        link: q('.cm-md-link'),
        images: q('.cm-md-image img'),
        quoteLines: q('.cm-md-line-quote'),
        bullets: q('.cm-md-bullet'),
        tasks: q('.cm-md-task'),
        fenceLang: q('.cm-md-fence-lang'),
        tableLines: q('.cm-md-line-table'),
        hr: q('.cm-md-hr'),
        katex: q('.katex'),
        visibleMarkers: q('.cm-md-marker'),
        text: document.querySelector('.cm-content')?.innerText ?? '',
      };
    })()`,
  );

  const hiddenSyntax =
    !counts.text.includes("**") &&
    !counts.text.includes("```") &&
    !counts.text.includes("](") &&
    !counts.text.includes("$$");

  // 滚动到列表区，断言无序列表/任务框 widget
  const listIdx = await evaluate(
    send,
    "window.__mdwell.getDoc().indexOf('- 无序列表一')",
  );
  await evaluate(send, `window.__mdwell.setCursor(${listIdx})`);
  await sleep(600);
  const listCounts = await evaluate(
    send,
    `(() => ({
      bullets: document.querySelectorAll('.cm-md-bullet').length,
      tasks: document.querySelectorAll('.cm-md-task').length,
    }))()`,
  );

  // 滚动到表格/公式区，断言行内+块公式 KaTeX
  const tableIdx = await evaluate(
    send,
    "window.__mdwell.getDoc().indexOf('| A')",
  );
  await evaluate(send, `window.__mdwell.setCursor(${tableIdx})`);
  await sleep(1200);
  const mathCounts = await evaluate(
    send,
    `(() => ({
      katex: document.querySelectorAll('.katex').length,
      blockMath: document.querySelectorAll('.cm-md-block-math .katex').length,
      inlineMath: document.querySelectorAll('.cm-md-inline-math .katex').length,
    }))()`,
  );

  // 滚动到表格位置（选区保持文首，表格为非活动态），断言表格 widget
  const tableFrom = await evaluate(
    send,
    "(() => { const b = window.__mdwell.model().blocks.find(x => x.kind === 'table'); return b ? b.from : -1; })()",
  );
  if (tableFrom > 0) {
    await evaluate(send, "window.__mdwell.setCursor(1)");
    await sleep(200);
    await evaluate(send, "window.__mdwell.scrollTo(0)");
    await sleep(200);
    await evaluate(send, `window.__mdwell.scrollTo(${tableFrom})`);
    await sleep(800);
  }
  const tableCounts = await evaluate(
    send,
    `(() => ({
      tableWidget: document.querySelectorAll('.cm-md-table').length,
      tableCells: document.querySelectorAll('.cm-md-table th, .cm-md-table td').length,
      scrollTop: document.querySelector('.cm-scroller')?.scrollTop,
      sel: window.__mdwell.selection(),
      blockDecos: window.__mdwell.blockDecos(),
    }))()`,
  );

  // 滚动到块公式附近（保持选区在文首，块处于非活动态）
  const mathFrom = await evaluate(
    send,
    "(() => { const b = window.__mdwell.model().blocks.find(x => x.kind === 'mathBlock'); return b ? b.from : -1; })()",
  );
  if (mathFrom > 0) {
    await evaluate(send, "window.__mdwell.scrollTo(0)");
    await sleep(200);
    await evaluate(send, `window.__mdwell.scrollTo(${mathFrom + 5})`);
    await sleep(900);
  }
  const mathScrolled = await evaluate(
    send,
    `(() => ({
      katex: document.querySelectorAll('.katex').length,
      blockMath: document.querySelectorAll('.cm-md-block-math .katex').length,
      inlineMath: document.querySelectorAll('.cm-md-inline-math .katex').length,
      outlineItems: document.querySelectorAll('#outline .outline-item').length,
      wordCount: document.querySelector('#status-right')?.textContent ?? '',
    }))()`,
  );

  // 光标进入粗体，应还原 ** 源码
  const strongPos = await evaluate(send, "window.__mdwell.getDoc().indexOf('粗体')");
  await evaluate(send, `window.__mdwell.setCursor(${strongPos})`);
  await sleep(500);
  const reveal = await evaluate(
    send,
    `(() => ({
      markers: document.querySelectorAll('.cm-md-marker').length,
      text: document.querySelector('.cm-content')?.innerText ?? '',
    }))()`,
  );
  const revealWorks = reveal.markers > 0 && reveal.text.includes("**");

  // 截图
  const shot = await send("Page.captureScreenshot", { format: "png" });
  const shotPath = path.join(root, "fixtures", "m2-screenshot.png");
  writeFileSync(shotPath, Buffer.from(shot.data, "base64"));

  const report = {
    counts: { ...counts, text: counts.text.slice(0, 120) + "…" },
    listCounts,
    tableCounts,
    mathCounts,
    mathScrolled,
    reveal: {
      markers: reveal.markers,
      textHasMarker: reveal.text.includes("**"),
      textSnippet: reveal.text.slice(0, 160),
    },
    hiddenSyntax,
    revealWorks,
    screenshot: shotPath,
  };
  console.log(JSON.stringify(report, null, 2));

  const katexTotal = Math.max(mathCounts.katex, mathScrolled.katex);
  const blockMathTotal = Math.max(mathCounts.blockMath, mathScrolled.blockMath);

  const pass =
    counts.headingLines >= 3 &&
    counts.strong >= 1 &&
    counts.em >= 1 &&
    counts.strike >= 1 &&
    counts.code >= 1 &&
    counts.link >= 1 &&
    counts.images >= 1 &&
    counts.quoteLines >= 1 &&
    counts.fenceLang >= 1 &&
    counts.hr >= 1 &&
    listCounts.bullets >= 1 &&
    listCounts.tasks >= 2 &&
    katexTotal >= 2 &&
    blockMathTotal >= 1 &&
    tableCounts.tableWidget >= 1 &&
    tableCounts.tableCells >= 4 &&
    mathScrolled.outlineItems >= 3 &&
    hiddenSyntax &&
    revealWorks;

  ws.close();
  process.exit(pass ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
