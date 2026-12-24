// P0 退出链路验证（dev）：菜单退出取消、原生 WM_CLOSE 取消、保存失败不退出、保存成功退出
// 外部临时目录；失败非零退出；结束后应用会被销毁（保存成功路径）
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const PORT = process.env.CDP_PORT ?? "9333";
const BASE = `http://127.0.0.1:${PORT}`;
const APP_URL = "http://localhost:1420";
const keep = process.env.P0_KEEP === "1";
const work = mkdtempSync(path.join(os.tmpdir(), "mdwell-p0-exit-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok) });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : " — " + detail}`);
};

async function pageTarget() {
  try {
    const list = await (await fetch(`${BASE}/json/list`)).json();
    return list.find((t) => t.type === "page" && t.url.startsWith(APP_URL)) ?? null;
  } catch {
    return null;
  }
}

async function connect() {
  const page = await pageTarget();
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
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result?.value;
}

function clickMenuItem(label) {
  return `(() => {
    const tab = Array.from(document.querySelectorAll('.menu-tab')).find(b => b.textContent === '文件');
    tab.click();
    const b = Array.from(document.querySelectorAll('.menu-panel .menu-item'))
      .find(x => x.querySelector('span')?.textContent === ${JSON.stringify(label)});
    b.click();
  })()`;
}

function clickExitButton(label) {
  return `(() => {
    const m = document.querySelector('.exit-modal');
    if (!m) return false;
    const b = Array.from(m.querySelectorAll('button')).find(x => x.textContent === ${JSON.stringify(label)});
    if (!b) return false;
    b.click();
    return true;
  })()`;
}

function postWmClose() {
  const script = `
$p = Get-Process mdwell -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*\\target\\debug\\*' } | Select-Object -First 1
if (-not $p) { 'NO_PROCESS'; exit 1 }
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class W { [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam); }
'@
$p.Refresh()
$h = $p.MainWindowHandle
if ($h -eq [IntPtr]::Zero) { 'NO_HWND'; exit 2 }
[void][W]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
"$($p.Id) $h"
`;
  return execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" }).trim();
}

async function alive(send) {
  try {
    return await evaluate(send, "Boolean(document.querySelector('.cm-editor'))");
  } catch {
    return false;
  }
}

async function main() {
  const named = path.join(work, "exit-named.md");
  writeFileSync(named, "# Exit\n", "utf8");

  const { ws, send } = await connect();
  await send("Runtime.enable");
  await sleep(500);

  // 场景 1：菜单退出 → 取消
  await evaluate(send, `window.__mdwell.openPath(${JSON.stringify(named)})`);
  await sleep(600);
  await evaluate(send, "window.__mdwell.insertAtCursor('EXIT_MENU_SENTINEL')");
  await sleep(200);
  await evaluate(send, clickMenuItem("退出"));
  await sleep(400);
  const modal1 = await evaluate(send, "Boolean(document.querySelector('.exit-modal'))");
  check("菜单退出弹出保存确认", modal1, "no .exit-modal");
  const btnTexts = await evaluate(
    send,
    "Array.from(document.querySelectorAll('.exit-modal button')).map(b => b.textContent)",
  );
  check("确认框含保存/放弃/取消", ["保存", "放弃修改", "取消"].every((t) => btnTexts.includes(t)), JSON.stringify(btnTexts));
  await evaluate(send, clickExitButton("取消"));
  await sleep(400);
  const alive1 = await alive(send);
  const content1 = await evaluate(send, "window.__mdwell.getDoc()");
  check("取消后窗口保留且内容完整", alive1 && content1.includes("EXIT_MENU_SENTINEL"), "app gone or content lost");

  // 场景 2：原生 WM_CLOSE → 取消（用未命名 dirty 标签，避免自动保存清 dirty）
  await evaluate(send, "window.__mdwell.newDoc()");
  await evaluate(send, "window.__mdwell.insertAtCursor('NATIVE_CLOSE_SENTINEL')");
  await sleep(200);
  const wm = postWmClose();
  check("WM_CLOSE 已投递", !wm.startsWith("NO_"), wm);
  await sleep(700);
  const modal2 = await evaluate(send, "Boolean(document.querySelector('.exit-modal'))");
  check("原生关闭同样弹保存确认", modal2, "no modal on WM_CLOSE");
  await evaluate(send, clickExitButton("取消"));
  await sleep(400);
  const alive2 = await alive(send);
  const nativeDoc = await evaluate(send, "window.__mdwell.getDoc()");
  check("原生关闭取消后仍存活且内容保留", alive2 && nativeDoc.includes("NATIVE_CLOSE_SENTINEL"), "app gone or content lost");
  // 关闭这个未命名测试标签，避免干扰后续保存路径
  await evaluate(send, "window.confirm = () => true");
  const untitledId = await evaluate(
    send,
    "window.__mdwell.tabs().find(t => t.path === null && t.dirty)?.id ?? null",
  );
  if (untitledId !== null) await evaluate(send, `window.__mdwell.closeTab(${untitledId})`);
  await sleep(300);

  // 场景 3：保存失败 → 不退出
  const namedId = await evaluate(
    send,
    `window.__mdwell.tabs().find(t => t.path === ${JSON.stringify(named)})?.id ?? null`,
  );
  if (namedId !== null) await evaluate(send, `window.__mdwell.activateTab(${namedId})`);
  await sleep(300);
  await evaluate(send, "window.__mdwell.insertAtCursor('EXIT_FAIL_SENTINEL')");
  await sleep(150);
  await evaluate(send, "window.__mdwell.setSaveFault({ failNext: true })");
  await evaluate(send, clickMenuItem("退出"));
  await sleep(400);
  await evaluate(send, clickExitButton("保存"));
  await sleep(900);
  const alive3 = await alive(send);
  const status3 = await evaluate(send, "window.__mdwell.status()");
  const dirty3 = await evaluate(send, "window.__mdwell.state().dirty");
  check("保存失败不退出", alive3, "app exited despite save failure");
  check("保存失败可见且保持 dirty", status3.includes("保存失败") && dirty3 === true, `status=${status3} dirty=${dirty3}`);

  // 场景 4：保存成功 → 退出（本次测试终点，应用会关闭）
  await evaluate(send, clickMenuItem("退出"));
  await sleep(400);
  await evaluate(send, clickExitButton("保存"));
  let gone = false;
  for (let i = 0; i < 30; i++) {
    await sleep(300);
    if (!(await pageTarget())) {
      gone = true;
      break;
    }
  }
  const disk = existsSync(named) ? readFileSync(named, "utf8") : "";
  check("保存并退出（进程结束）", gone, "page still present");
  check("退出前内容已落盘", disk.includes("EXIT_MENU_SENTINEL"), disk);

  try {
    ws.close();
  } catch {
    /* ignore */
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\nP0 EXIT RESULT: ${results.length - failed.length}/${results.length} passed`);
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
