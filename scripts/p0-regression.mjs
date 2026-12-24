// P0 回归：表格保真（无操作/单格编辑/行列对齐/撤销/落盘）+ 多标签自动保存与保存竞态
// 外部工作根目录：P0_ROOT 或参数 1；默认系统临时目录。失败非零退出；默认清理（P0_KEEP=1 保留）。
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = process.env.CDP_PORT ?? "9333";
const BASE = `http://127.0.0.1:${PORT}`;
const APP_URL = "http://localhost:1420";
const keep = process.env.P0_KEEP === "1";
const requestedRoot = process.env.P0_ROOT || process.argv[2] || "";
const work = requestedRoot
  ? (mkdirSync(requestedRoot, { recursive: true }), requestedRoot)
  : mkdtempSync(path.join(os.tmpdir(), "mdwell-p0-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail: ok ? "" : detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : " — " + detail}`);
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function fileSha(p) {
  return existsSync(p) ? sha256(readFileSync(p)) : "<missing>";
}

const tableSrc = [
  "# 表格保真",
  "",
  "外部前文 alpha",
  "",
  "| 列1 | 列2 | 列3 | 列4 | 列5 | 列6 |",
  "| --- | --- | --- | --- | --- | --- |",
  "| **粗体保留** | `code_keep` | [链接](https://example.com) | $x^2$ | ~~删除~~ | a\\|b |",
  "",
  "外部后文 omega",
  "",
].join("\n");

const RAW_CELLS = [
  "**粗体保留**",
  "`code_keep`",
  "[链接](https://example.com)",
  "$x^2$",
  "~~删除~~",
  "a\\|b",
];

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
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description ?? ""));
  }
  return r.result?.value;
}

const tableLineCount = (doc) => doc.split("\n").filter((l) => l.trim().startsWith("|")).length;
const colCount = (doc) => {
  const first = doc.split("\n").find((l) => l.trim().startsWith("|"));
  if (!first) return 0;
  return first.trim().replace(/^\|/, "").replace(/\|\s*$/, "").split("|").length;
};

async function main() {
  const tablePath = path.join(work, "table.md");
  const aPath = path.join(work, "A.md");
  const bPath = path.join(work, "B.md");
  const cPath = path.join(work, "C.md");
  writeFileSync(tablePath, tableSrc, "utf8");
  writeFileSync(aPath, "# A\n", "utf8");
  writeFileSync(bPath, "# B\n", "utf8");
  writeFileSync(cPath, "# C\n", "utf8");

  const { ws, send } = await connect();
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.reload", { ignoreCache: true });
  await sleep(1800);
  for (let i = 0; i < 40; i++) {
    if (await evaluate(send, "Boolean(window.__mdwell)").catch(() => false)) break;
    await sleep(500);
  }

  // 表格 cell 激活：真实鼠标按下 + focus（后台窗口 focus 事件可能被抑制）
  const activateCell = (index) =>
    evaluate(
      send,
      `(() => {
        const c = document.querySelectorAll('.cm-md-table .cm-md-cell');
        const el = c[${index}];
        el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
        el.focus();
      })()`,
    );

  // ── P0-01a 表格无操作：focus/blur 不得改内存/磁盘 ──
  const shaBefore = fileSha(tablePath);
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(tablePath)})`);
  await sleep(1200);
  const rich0 = await evaluate(
    send,
    `(() => {
      const c = document.querySelectorAll('.cm-md-table .cm-md-cell');
      return {
        cells: c.length,
        strong: Boolean(c[6]?.querySelector('strong')),
        code: Boolean(c[7]?.querySelector('code.cm-cell-code')),
        link: Boolean(c[8]?.querySelector('a[href="https://example.com"]')),
        math: Boolean(c[9]?.querySelector('.katex, .cm-cell-math')),
        del: Boolean(c[10]?.querySelector('del')),
      };
    })()`,
  );
  check("表格渲染 12 格", rich0.cells === 12, JSON.stringify(rich0));
  check("非编辑态富文本显示（粗体/代码/链接/公式/删除线）", rich0.strong && rich0.code && rich0.link && rich0.math && rich0.del, JSON.stringify(rich0));

  await activateCell(1);
  await activateCell(7);
  await evaluate(send, "document.activeElement && document.activeElement.blur && document.activeElement.blur()");
  await sleep(1600);
  const noop = await evaluate(
    send,
    `({ doc: window.__mdwell.getDoc(), dirty: window.__mdwell.state().dirty })`,
  );
  check("无操作 focus/blur 不改内存", noop.doc === tableSrc, "doc changed");
  check("无操作 focus/blur 不置 dirty", noop.dirty === false, `dirty=${noop.dirty}`);
  check("无操作不落盘（SHA 不变）", fileSha(tablePath) === shaBefore, `${shaBefore} -> ${fileSha(tablePath)}`);

  // ── P0-01b 单格编辑：只改该格，其他单元格与表外源码保留 ──
  await activateCell(6);
  await sleep(200);
  await evaluate(
    send,
    `(() => {
      const c = document.querySelectorAll('.cm-md-table .cm-md-cell');
      const cell = c[6];
      cell.textContent = (cell.textContent ?? '') + 'X';
      cell.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'X' }));
    })()`,
  );
  await sleep(900);
  await evaluate(send, "document.activeElement && document.activeElement.blur && document.activeElement.blur()");
  await sleep(500);
  const edited = await evaluate(send, "window.__mdwell.getDoc()");
  check("单格编辑写入该格", edited.includes("| **粗体保留**X |"), edited.slice(0, 400));
  const preserved = RAW_CELLS.slice(1).every((raw) => edited.includes(raw));
  check("其余单元格原始 Markdown 保留", preserved, edited);
  check("表外源码保留", edited.includes("外部前文 alpha") && edited.includes("外部后文 omega"), edited);
  check("表格结构保持 6 列 3 行", colCount(edited) === 6 && tableLineCount(edited) === 3, `cols=${colCount(edited)} rows=${tableLineCount(edited)}`);

  await sleep(1800);
  const diskAfterEdit = readFileSync(tablePath, "utf8");
  check("编辑后保存到磁盘且与内存一致", diskAfterEdit === edited, "disk != doc");

  // ── P0-01c 撤销/重做 ──
  await evaluate(send, "window.__mdwell.undo()");
  await sleep(700);
  const undone = await evaluate(send, "window.__mdwell.getDoc()");
  check("撤销恢复原表", undone === tableSrc, "undo mismatch");
  await evaluate(send, "window.__mdwell.redo()");
  await sleep(700);
  const redone = await evaluate(send, "window.__mdwell.getDoc()");
  check("重做恢复编辑", redone === edited, "redo mismatch");

  // ── P0-01d 行列/对齐操作保留内容 ──
  const clickCorner = async (label) => {
    await evaluate(send, "document.querySelector('.cm-md-table-corner').click()");
    await sleep(150);
    await evaluate(
      send,
      `(() => {
        const b = Array.from(document.querySelectorAll('.cm-md-table-menu button'))
          .find(x => x.textContent === ${JSON.stringify(label)});
        b.click();
      })()`,
    );
    await sleep(600);
  };
  // 插入行 → 删除刚插入的行
  await activateCell(6);
  await clickCorner("下方插入行");
  const rows4 = await evaluate(send, "window.__mdwell.getDoc()");
  check("下方插入行", tableLineCount(rows4) === 4, `rows=${tableLineCount(rows4)}`);
  await activateCell(12);
  await clickCorner("删除本行");
  const rows3 = await evaluate(send, "window.__mdwell.getDoc()");
  check("删除本行", tableLineCount(rows3) === 3, `rows=${tableLineCount(rows3)}`);
  // 插入列 → 删除刚插入的列
  await activateCell(6);
  await clickCorner("右侧插入列");
  const cols7 = await evaluate(send, "window.__mdwell.getDoc()");
  check("右侧插入列", colCount(cols7) === 7, `cols=${colCount(cols7)}`);
  await activateCell(8);
  await clickCorner("删除本列");
  const cols6 = await evaluate(send, "window.__mdwell.getDoc()");
  check("删除本列", colCount(cols6) === 6, `cols=${colCount(cols6)}`);
  // 对齐
  await activateCell(9);
  await clickCorner("居中");
  const aligned = await evaluate(send, "window.__mdwell.getDoc()");
  const delim = aligned.split("\n").find((l) => l.includes("---")) ?? "";
  check("居中写回对齐分隔行", delim.includes(":---:"), delim);
  check("行列/对齐操作后内容仍保留", RAW_CELLS.every((raw) => aligned.includes(raw)), aligned);

  // ── P0-02a 多标签自动保存：切走后仍保存 ──
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(aPath)})`);
  await sleep(500);
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(bPath)})`);
  await sleep(500);
  const tabList = await evaluate(send, "window.__mdwell.tabs()");
  const aId = tabList.find((t) => t.path === aPath)?.id;
  await evaluate(send, `window.__mdwell.activateTab(${aId})`);
  await sleep(300);
  await evaluate(send, "window.__mdwell.insertAtCursor('AUTO_A_SENTINEL_20532')");
  const bId = tabList.find((t) => t.path === bPath)?.id;
  await evaluate(send, `window.__mdwell.activateTab(${bId})`);
  await sleep(3000);
  const aDisk = readFileSync(aPath, "utf8");
  check("切到干净标签后 A 仍自动保存", aDisk.includes("AUTO_A_SENTINEL_20532"), aDisk);
  check("B 未被波及", readFileSync(bPath, "utf8") === "# B\n", "B changed");
  const stateA = await evaluate(
    send,
    `window.__mdwell.tabs().find(t => t.path === ${JSON.stringify(aPath)})`,
  );
  check("A 保存后 dirty 清零", stateA && stateA.dirty === false, JSON.stringify(stateA));

  // 重开验证
  await evaluate(send, `window.__mdwell.closeTab(${aId})`);
  await sleep(300);
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(aPath)})`);
  await sleep(700);
  const reopenedA = await evaluate(send, "window.__mdwell.getDoc()");
  check("重开 A 内容为已保存版本", reopenedA.includes("AUTO_A_SENTINEL_20532"), reopenedA);

  // ── P0-02b 保存竞态/故障 ──
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(cPath)})`);
  await sleep(500);
  await evaluate(send, "window.__mdwell.setSaveFault({ delayMs: 1200 })");
  await evaluate(send, "window.__mdwell.insertAtCursor('AAA')");
  await sleep(1700);
  await evaluate(send, "window.__mdwell.insertAtCursor('BBB')");
  await sleep(5200);
  const cDisk = readFileSync(cPath, "utf8");
  check("保存中继续输入不丢字", cDisk.includes("AAABBB"), cDisk);
  const cState = await evaluate(
    send,
    `window.__mdwell.tabs().find(t => t.path === ${JSON.stringify(cPath)})`,
  );
  check("竞态后 dirty 最终清零", cState && cState.dirty === false, JSON.stringify(cState));
  await evaluate(send, "window.__mdwell.setSaveFault({ delayMs: 0 })");

  await evaluate(send, "window.__mdwell.setSaveFault({ failNext: true })");
  await evaluate(send, "window.__mdwell.insertAtCursor('FAIL1')");
  await sleep(2400);
  const status = await evaluate(send, "window.__mdwell.status()");
  check("自动保存失败可见", status.includes("自动保存失败"), status);
  check("失败后磁盘不含新内容", !readFileSync(cPath, "utf8").includes("FAIL1"), "unexpected write");
  await evaluate(send, "window.__mdwell.insertAtCursor('OK')");
  await sleep(2200);
  check("下次编辑后重试成功", readFileSync(cPath, "utf8").includes("FAIL1OK"), readFileSync(cPath, "utf8"));

  await evaluate(send, "window.__mdwell.setSaveFault({ delayMs: 2000 })");
  await evaluate(send, "window.__mdwell.insertAtCursor('CC')");
  await sleep(1600);
  const manualSave = await evaluate(send, "window.__mdwell.save()");
  await sleep(300);
  const status2 = await evaluate(send, "window.__mdwell.status()");
  check("自动保存进行中手动保存串行成功", manualSave === true && !status2.includes("失败"), `save=${manualSave} status=${status2}`);
  check("并发后磁盘包含全部输入", readFileSync(cPath, "utf8").includes("AAABBBFAIL1OKCC"), readFileSync(cPath, "utf8"));
  await evaluate(send, "window.__mdwell.setSaveFault({ delayMs: 0 })");

  // 收尾：关闭 dirty=false 的标签，避免清理时回写
  const finalTabs = await evaluate(send, "window.__mdwell.tabs()");
  for (const t of finalTabs) {
    if (!t.dirty) await evaluate(send, `window.__mdwell.closeTab(${t.id})`);
  }
  ws.close();

  const failed = results.filter((r) => !r.ok);
  console.log(`\nP0 RESULT: ${results.length - failed.length}/${results.length} passed`);
  process.exitCode = failed.length === 0 ? 0 : 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 2;
  })
  .finally(() => {
    if (!keep) {
      try {
        rmSync(work, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    } else {
      console.log(`kept work dir: ${work}`);
    }
  });
