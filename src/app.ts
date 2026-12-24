import { confirm, message, open, save } from "@tauri-apps/plugin-dialog";
import { redoDepth, undoDepth } from "@codemirror/commands";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import type { EditorState } from "@codemirror/state";
import { createMainEditor, type MainEditor } from "./editor/editor";
import * as cmd from "./editor/commands";
import { focusTableWidgetSoon } from "./editor/tableFocus";
import { canInsertImageNow } from "./editor/imageTarget";
import { createMenuBar, type MenuDef } from "./ui/menuBar";
import { showContextMenu } from "./ui/contextMenu";
import type { DocModel } from "./wasm/types";
import {
  allowAssetPath,
  copyImageToAssets,
  isAppError,
  listDirectory,
  pathExists,
  readTextFile,
  saveImageBytes,
  startupFile,
  writeTextFile,
  type DirEntryInfo,
  type Eol,
  type FileStamp,
} from "./services/api";
import { exportToHtmlFile, printToPdf } from "./export/exporter";
import {
  formatShortcut,
  isMac,
  INLINE_CODE_SHORTCUT,
  QUOTE_SHORTCUT,
  REPLACE_SHORTCUT,
} from "./shortcuts";
import { detectSep, dirname, joinPath } from "./paths";
import { buildTableSnippet, clampTableSize } from "./editor/tableSource";

interface DocMeta {
  path: string | null;
  encoding: string;
  bom: boolean;
  eol: Eol;
  stamp: FileStamp | null;
  dirty: boolean;
  conflict: boolean;
  /** 打开时解码有损（含替换字符）：自动保存暂停，手动保存需确认 */
  lossy: boolean;
}

interface Tab {
  id: number;
  meta: DocMeta;
  state: EditorState;
  scrollTop: number;
  /** 该标签独立的自动保存计时器 */
  saveTimer?: number;
  /** 每次编辑 +1；保存完成时用于判断期间是否有新输入 */
  editEpoch: number;
  saving: boolean;
  saveAgain: boolean;
}

const RECENT_KEY = "mdwell.recent";
const MAX_RECENT = 12;
const IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;
const MD_RE = /\.(md|markdown|txt)$/i;

function basename(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

function defaultMeta(path: string | null): DocMeta {
  return {
    path,
    encoding: "UTF-8",
    bom: false,
    eol: "lf",
    stamp: null,
    dirty: false,
    conflict: false,
    lossy: false,
  };
}

function loadRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const arr = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function addRecent(path: string): void {
  const list = loadRecent().filter((p) => p !== path);
  list.unshift(path);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function renderApp(root: HTMLElement): void {
  root.innerHTML = `
    <div class="app" id="app-root">
      <div class="menubar" id="menubar"></div>
      <div class="toolbar">
        <button id="btn-undo" type="button" title="${formatShortcut("Ctrl+Z")}">↶ 上一步</button>
        <button id="btn-redo" type="button" title="${formatShortcut("Ctrl+Shift+Z")}">↷ 下一步</button>
        <span class="toolbar-sep"></span>
        <button id="btn-open" type="button" title="${formatShortcut("Ctrl+O")}">打开</button>
        <button id="btn-save" type="button" title="${formatShortcut("Ctrl+S")}">保存</button>
        <button id="btn-save-as" type="button" title="${formatShortcut("Ctrl+Shift+S")}">另存为</button>
        <span class="toolbar-sep"></span>
        <button id="btn-open-folder" type="button">打开文件夹</button>
        <span class="toolbar-sep"></span>
        <button id="btn-export-html" type="button">导出 HTML</button>
        <button id="btn-export-pdf" type="button">导出 PDF</button>
        <span class="toolbar-sep"></span>
        <label class="tool-toggle"><input type="checkbox" id="opt-focus" /> 专注</label>
        <label class="tool-toggle"><input type="checkbox" id="opt-typewriter" /> 打字机</label>
        <span class="toolbar-sep"></span>
        <select id="recent-select" title="最近文件"><option value="">最近文件…</option></select>
        <span id="doc-title" class="doc-title">未命名</span>
        <span id="status-msg" class="status-msg"></span>
      </div>
      <div class="tabbar" id="tabbar"></div>
      <div class="main-row">
        <aside class="sidebar" id="sidebar">
          <div class="sidebar-section">
            <div class="sidebar-title">文件</div>
            <div id="filetree" class="filetree">未打开文件夹</div>
          </div>
          <div class="sidebar-section">
            <div class="sidebar-title">大纲</div>
            <nav id="outline"></nav>
          </div>
        </aside>
        <div class="editor-host"></div>
      </div>
      <div class="statusbar">
        <span id="status-left">未命名</span>
        <span id="status-right"></span>
      </div>
    </div>`;

  const appRoot = root.querySelector<HTMLDivElement>("#app-root")!;
  const host = root.querySelector<HTMLDivElement>(".editor-host")!;
  const titleEl = root.querySelector<HTMLSpanElement>("#doc-title")!;
  const msgEl = root.querySelector<HTMLSpanElement>("#status-msg")!;
  const leftEl = root.querySelector<HTMLSpanElement>("#status-left")!;
  const rightEl = root.querySelector<HTMLSpanElement>("#status-right")!;
  const recentSel = root.querySelector<HTMLSelectElement>("#recent-select")!;
  const outlineEl = root.querySelector<HTMLElement>("#outline")!;
  const tabbar = root.querySelector<HTMLDivElement>("#tabbar")!;
  const filetree = root.querySelector<HTMLDivElement>("#filetree")!;

  const tabs: Tab[] = [];
  let activeId = -1;
  let nextId = 1;
  let folderRoot: string | null = null;
  let editor: MainEditor;

  const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;

  const activeTab = (): Tab | null => tabs.find((t) => t.id === activeId) ?? null;

  const setMessage = (text: string) => {
    msgEl.textContent = text;
  };

  const refreshChrome = () => {
    const t = activeTab();
    if (!t) return;
    const name = t.meta.path ? basename(t.meta.path) : "未命名";
    titleEl.textContent = `${t.meta.dirty ? "● " : ""}${name}`;
    leftEl.textContent = `${t.meta.path ?? "未命名"} · ${t.meta.encoding}${t.meta.bom ? " (BOM)" : ""} · ${t.meta.eol.toUpperCase()}`;
    document.title = `${t.meta.dirty ? "● " : ""}${name} — mdwell`;
  };

  const renderTabs = () => {
    tabbar.innerHTML = "";
    for (const t of tabs) {
      const el = document.createElement("div");
      el.className = `tab${t.id === activeId ? " tab-active" : ""}`;
      el.dataset.tabId = String(t.id);
      const label = document.createElement("span");
      label.className = "tab-label";
      label.textContent = `${t.meta.dirty ? "● " : ""}${t.meta.path ? basename(t.meta.path) : "未命名"}`;
      label.title = t.meta.path ?? "未命名";
      label.addEventListener("click", () => activate(t.id));
      const close = document.createElement("button");
      close.type = "button";
      close.className = "tab-close";
      close.textContent = "×";
      close.addEventListener("click", (e) => {
        e.stopPropagation();
        void closeTab(t.id);
      });
      el.appendChild(label);
      el.appendChild(close);
      tabbar.appendChild(el);
    }
  };

  const updateOutline = (model: DocModel) => {
    const s = model.stats;
    rightEl.textContent = `${s.words} 字 · ${s.chars} 字符 · ${s.paragraphs} 段 · ${model.outline.length} 标题`;
    outlineEl.innerHTML = "";
    for (const h of model.outline) {
      const a = document.createElement("a");
      a.className = `outline-item outline-h${h.level}`;
      a.textContent = h.text || "（无标题）";
      a.href = "#";
      a.addEventListener("click", (e) => {
        e.preventDefault();
        editor.gotoPos(h.from);
      });
      outlineEl.appendChild(a);
    }
  };

  const persistActive = () => {
    const t = activeTab();
    if (t && editor) {
      // 表格防抖可能还没回写：先同步 flush，再取状态，避免切标签丢修改
      editor.flushPendingEdits();
      t.state = editor.getState();
      t.scrollTop = editor.view.scrollDOM.scrollTop;
    }
  };

  const activate = (id: number, force = false) => {
    // 退出确认期间禁止用户切换标签（退出流程内部用 force=true）
    if (exitFlowRunning && !force) return;
    if (id === activeId) return;
    persistActive();
    const t = tabs.find((x) => x.id === id);
    if (!t) return;
    activeId = id;
    editor.setState(t.state, t.meta.path);
    requestAnimationFrame(() => {
      editor.view.scrollDOM.scrollTop = t.scrollTop;
    });
    renderTabs();
    refreshChrome();
    updateOutline(editor.getModel());
    refreshUndoButtons();
    setMessage(t.meta.conflict ? "外部修改冲突：请重新打开文件" : "");
  };

  const newTab = (text = "", path: string | null = null, meta?: DocMeta): Tab => {
    const t: Tab = {
      id: nextId++,
      meta: meta ?? defaultMeta(path),
      state: editor.createState(text, path),
      scrollTop: 0,
      editEpoch: 0,
      saving: false,
      saveAgain: false,
    };
    tabs.push(t);
    return t;
  };

  // 正在走关闭确认的标签，防止重复点击弹出多个对话框
  const closingTabs = new Set<number>();
  // 关闭/退出流程互斥：任一方进行中时，另一方与自动保存都让路
  let closingOthers = false;
  let exitFlowRunning = false;
  /** 退出确认期间收到的 Finder/拖放打开请求：取消退出后再处理 */
  const pendingOpen: string[] = [];
  /** 关闭未保存标签的三态对话框：保存 / 不保存 / 取消。 */
  const askCloseChoice = async (name: string): Promise<"save" | "discard" | "cancel"> => {
    try {
      const res = await message(`「${name}」有未保存的修改，关闭前要保存吗？`, {
        title: "关闭标签",
        kind: "warning",
        buttons: { yes: "保存", no: "不保存", cancel: "取消" },
      });
      if (res === "保存") return "save";
      if (res === "不保存") return "discard";
      return "cancel";
    } catch {
      return "cancel"; // 对话框不可用时保守处理：不关闭
    }
  };

  const restoreAutosave = (t: Tab) => {
    if (
      tabs.includes(t) &&
      t.meta.dirty &&
      !t.meta.conflict &&
      !t.meta.lossy &&
      t.saveTimer === undefined
    ) {
      scheduleAutosave(t);
    }
  };

  const closeTab = async (id: number): Promise<void> => {
    if (exitFlowRunning) return;
    const idx0 = tabs.findIndex((t) => t.id === id);
    if (idx0 < 0 || closingTabs.has(id)) return;
    const t = tabs[idx0];
    if (id === activeId && editor) editor.flushPendingEdits();
    const name = t.meta.path ? basename(t.meta.path) : "未命名";
    if (t.meta.dirty) {
      // 弹窗前暂停自动保存：确认框停留期间不能把修改悄悄写盘
      if (t.saveTimer !== undefined) {
        window.clearTimeout(t.saveTimer);
        t.saveTimer = undefined;
      }
      closingTabs.add(id);
      try {
        const choice = await askCloseChoice(name);
        if (choice === "cancel" || exitFlowRunning) {
          restoreAutosave(t);
          return;
        }
        if (choice === "save") {
          const ok = await doSave(false, t);
          if (!ok) {
            // 保存失败或用户在保存对话框里取消：不关闭
            restoreAutosave(t);
            return;
          }
          if (!tabs.includes(t)) return;
          if (t.meta.dirty) {
            // 保存期间又有新输入，不能直接丢弃
            setMessage("保存期间又有新修改，已取消关闭");
            restoreAutosave(t);
            return;
          }
        }
        // discard：直接关闭
      } finally {
        closingTabs.delete(id);
      }
    }
    // await 期间标签可能已被关掉/状态已变，重新定位
    const idx = tabs.findIndex((x) => x.id === id);
    if (idx < 0) return;
    if (t.saveTimer !== undefined) window.clearTimeout(t.saveTimer);
    const wasActive = id === activeId;
    tabs.splice(idx, 1);
    if (wasActive) {
      activeId = -1;
      if (tabs.length === 0) {
        const nt = newTab();
        activate(nt.id);
      } else {
        activate(tabs[Math.max(0, idx - 1)].id);
      }
    }
    renderTabs();
    refreshChrome();
  };

  const scheduleAutosave = (t: Tab) => {
    if (t.saveTimer !== undefined) window.clearTimeout(t.saveTimer);
    t.saveTimer = window.setTimeout(() => {
      t.saveTimer = undefined;
      void silentSave(t);
    }, 1500);
  };

  const openPath = async (path: string) => {
    if (exitFlowRunning) {
      // 退出确认期间不打开/切换文档，排队等待取消退出
      pendingOpen.push(path);
      return;
    }
    const existing = tabs.find((t) => t.meta.path === path);
    if (existing) {
      activate(existing.id);
      return;
    }
    try {
      const payload = await readTextFile(path);
      const meta: DocMeta = {
        path: payload.path,
        encoding: payload.encoding,
        bom: payload.bom,
        eol: payload.eol,
        stamp: payload.stamp,
        dirty: false,
        conflict: false,
        lossy: payload.lossy,
      };
      const dir = payload.path.replace(/[\\/][^\\/]*$/, "");
      if (dir) await allowAssetPath(dir).catch(() => undefined);
      const t = newTab(payload.content, payload.path, meta);
      activate(t.id);
      addRecent(payload.path);
      refreshRecent();
      if (payload.warnings.length > 0) {
        setMessage(payload.warnings.join("；"));
        // 编码/换行提示不能只留在状态栏：用原生对话框明确告知
        void message(payload.warnings.join("\n"), {
          title: "打开文件提示",
          kind: "warning",
        }).catch(() => undefined);
      } else {
        setMessage("");
      }
    } catch (err) {
      setMessage(isAppError(err) ? `打开失败：${err.message}` : `打开失败：${String(err)}`);
    }
  };

  const doOpen = async () => {
    if (exitFlowRunning) return;
    const selected = await open({
      multiple: false,
      directory: false,
      filters: [{ name: "Markdown", extensions: ["md", "markdown", "txt"] }],
    });
    if (typeof selected === "string") await openPath(selected);
  };

  // 测试用故障注入：延迟/失败下一次保存（仅 dev 钩子可设置）
  const testFault = { delayMs: 0, failNext: false };
  const writeWithFault = async (req: Parameters<typeof writeTextFile>[0]) => {
    if (testFault.delayMs > 0) await new Promise((r) => setTimeout(r, testFault.delayMs));
    if (testFault.failNext) {
      testFault.failNext = false;
      throw { kind: "io", message: "注入的保存失败（测试）" };
    }
    return writeTextFile(req);
  };

  const acquireSave = async (t: Tab): Promise<boolean> => {
    const start = Date.now();
    while (t.saving) {
      if (Date.now() - start > 15000) return false;
      await new Promise((r) => setTimeout(r, 50));
    }
    t.saving = true;
    return true;
  };

  const releaseSave = (t: Tab) => {
    t.saving = false;
    if (t.saveAgain) {
      t.saveAgain = false;
      if (t.meta.dirty && !t.meta.conflict) scheduleAutosave(t);
    }
  };

  interface SaveEncodingOverride {
    encoding: string;
    bom: boolean;
  }

  const doSave = async (
    saveAs = false,
    tab?: Tab,
    override?: SaveEncodingOverride,
    allowUtf8Offer = true,
  ): Promise<boolean> => {
    const t = tab ?? activeTab();
    if (!t) return false;
    // 取文档内容前先同步回写表格防抖（⌘S 常发生在 350ms 防抖窗口内）
    if (t.id === activeId && editor) editor.flushPendingEdits();
    if (!(await acquireSave(t))) {
      setMessage("正在自动保存，请稍后再试");
      return false;
    }
    try {
      // 另存为：目标路径先放局部变量，写盘成功后才改标签绑定，
      // 否则写入失败会把标签错误绑到新路径并丢掉原文件的冲突基准。
      let targetPath = t.meta.path;
      let expected = t.meta.stamp;
      let targetChanged = false;
      if (!t.meta.path || saveAs) {
        const target = await save({
          filters: [{ name: "Markdown", extensions: ["md"] }],
          defaultPath: t.meta.path ?? "未命名.md",
        });
        if (!target) return false;
        if (target !== t.meta.path) {
          if (tabs.some((x) => x.id !== t.id && x.meta.path === target)) {
            setMessage(`「${basename(target)}」已在另一标签打开，请先关闭或改用该标签`);
            return false;
          }
          targetPath = target;
          // 新路径没有已知文件戳（首次写入后由后端返回 stamp）
          expected = null;
          targetChanged = true;
        }
      }
      if (!targetPath) return false;
      const savePath = targetPath;
      if (t.meta.lossy) {
        const ok = await confirm(
          `「${basename(savePath)}」打开时有解码错误（内容含替换字符）。继续保存会以当前内容覆盖原文件。仍要保存吗？`,
          { title: "编码提示", kind: "warning", okLabel: "保存", cancelLabel: "取消" },
        );
        if (!ok) {
          setMessage("已取消保存：文件存在解码错误");
          return false;
        }
      }
      // 等保存锁、选路径、空内容确认期间可能又有输入：读 content 前再 flush 一次
      if (t.id === activeId && editor) editor.flushPendingEdits();
      // 真正写盘前才清自动保存计时器：取消另存为/保存失败时由 finally 重新排队
      if (t.saveTimer !== undefined) {
        window.clearTimeout(t.saveTimer);
        t.saveTimer = undefined;
      }
      const epoch = t.editEpoch;
      const content = t.id === activeId ? editor.getDoc() : t.state.doc.toString();
      const writeEncoding = override?.encoding ?? t.meta.encoding;
      const writeBom = override?.bom ?? t.meta.bom;
      const write = (allowEmpty: boolean) =>
        writeWithFault({
          path: savePath,
          content,
          encoding: writeEncoding,
          bom: writeBom,
          eol: t.meta.eol,
          expected,
          allowEmpty,
        });
      let res: Awaited<ReturnType<typeof writeWithFault>>;
      try {
        res = await write(false);
      } catch (err) {
        if (!(isAppError(err) && err.kind === "emptyOverwrite")) throw err;
        // 手动保存空内容：必须用户确认后才允许清空磁盘文件。
        // 用 Tauri 原生对话框：macOS WKWebView 的 window.confirm 不可靠。
        const ok = await confirm(
          `「${basename(savePath)}」当前为空，保存会清空磁盘上的文件。确定保存吗？`,
          { title: "保存确认", kind: "warning", okLabel: "保存", cancelLabel: "取消" },
        );
        if (!ok) {
          setMessage("已取消保存：文档为空");
          return false;
        }
        res = await write(true);
      }
      // 写盘成功后才切换到新路径/新编码
      if (targetChanged) t.meta.path = savePath;
      if (override) {
        t.meta.encoding = override.encoding;
        t.meta.bom = override.bom;
      }
      t.meta.lossy = false;
      t.meta.stamp = res.stamp;
      if (t.editEpoch === epoch) {
        t.meta.dirty = false;
      } else {
        // 保存期间又有新输入：不能拿旧结果清 dirty
        t.meta.dirty = true;
        scheduleAutosave(t);
      }
      t.meta.conflict = false;
      // 首次保存/另存为后授权新目录的 asset 协议，否则新文档里的本地图片会被拦截
      if (targetChanged && t.meta.path) {
        const dir = dirname(t.meta.path);
        if (dir) await allowAssetPath(dir).catch(() => undefined);
      }
      if (t.id === activeId) {
        // 只有路径真的变了才刷新预览：普通保存调 setDocPath 会派发 refreshPreview，
        // 可能重建表格 widget 抹掉写盘期间的新输入。
        if (targetChanged) editor.setDocPath(t.meta.path);
        refreshChrome();
      }
      if (t.meta.path) addRecent(t.meta.path);
      refreshRecent();
      renderTabs();
      setMessage(`已保存（${res.bytesWritten} 字节）`);
      return true;
    } catch (err) {
      if (isAppError(err)) {
        const hint =
          err.kind === "conflict"
            ? "文件已被外部修改，保存已中止（请重新打开）"
            : err.kind === "unencodable"
              ? `${err.message}`
              : `保存失败：${err.message}`;
        setMessage(hint);
        if (err.kind === "unencodable" && allowUtf8Offer && !override) {
          // 保存锁在 finally 里释放；下一拍再弹「另存为 UTF-8」
          window.setTimeout(() => void offerUtf8Save(t), 0);
        }
      } else {
        setMessage(`保存失败：${String(err)}`);
      }
      return false;
    } finally {
      releaseSave(t);
      // 取消另存为 / 保存失败后恢复自动保存，避免脏文件此后不再落盘
      if (
        tabs.includes(t) &&
        t.meta.path &&
        t.meta.dirty &&
        !t.meta.conflict &&
        !t.meta.lossy &&
        t.saveTimer === undefined
      ) {
        scheduleAutosave(t);
      }
    }
  };

  /** 保存因编码无法表示时：提示并另存为 UTF-8（成功后才切换编码/路径）。 */
  const offerUtf8Save = async (t: Tab): Promise<void> => {
    if (!tabs.includes(t) || exitFlowRunning) return;
    let ok = false;
    try {
      ok = await confirm(
        `当前编码 ${t.meta.encoding} 无法表示新增字符。是否另存为 UTF-8？`,
        {
          title: "编码提示",
          kind: "warning",
          okLabel: "另存为 UTF-8",
          cancelLabel: "取消",
        },
      );
    } catch {
      ok = false;
    }
    if (!ok) return;
    await doSave(true, t, { encoding: "UTF-8", bom: false }, false);
  };

  const silentSave = async (t: Tab) => {
    if (!tabs.includes(t)) return;
    // 正在退出 / 正在弹关闭确认：不要背后写盘（用户可能正要点「放弃」）
    if (exitFlowRunning || closingTabs.has(t.id)) return;
    if (!t.meta.path || !t.meta.dirty || t.meta.conflict) return;
    // 自动保存也要基于最新文档：先回写表格防抖（组合输入中跳过，避免打断 IME）
    if (t.id === activeId && editor) editor.flushPendingEdits(false);
    if (t.meta.lossy) {
      // 解码有损的文件绝不自动保存，避免把替换字符写回磁盘
      if (t.id === activeId) setMessage("文件解码含替换字符，已暂停自动保存；请手动保存确认");
      return;
    }
    if (t.saving) {
      t.saveAgain = true;
      return;
    }
    t.saving = true;
    const epoch = t.editEpoch;
    const content = t.id === activeId ? editor.getDoc() : t.state.doc.toString();
    try {
      const res = await writeWithFault({
        path: t.meta.path,
        content,
        encoding: t.meta.encoding,
        bom: t.meta.bom,
        eol: t.meta.eol,
        expected: t.meta.stamp,
        allowEmpty: false,
      });
      if (!tabs.includes(t)) return;
      t.meta.stamp = res.stamp;
      if (t.editEpoch === epoch) {
        t.meta.dirty = false;
      } else {
        t.meta.dirty = true;
        scheduleAutosave(t);
      }
      renderTabs();
      if (t.id === activeId) {
        refreshChrome();
        setMessage("已自动保存");
      }
    } catch (err) {
      if (isAppError(err) && err.kind === "conflict") {
        t.meta.conflict = true;
        if (t.id === activeId) setMessage("文件已被外部修改，自动保存已暂停");
      } else if (isAppError(err) && err.kind === "emptyOverwrite") {
        // 空内容保护：自动保存绝不把非空文件截断；等用户手动保存时确认
        if (t.id === activeId) {
          setMessage(`文档为空，已跳过自动保存（按 ${formatShortcut("Ctrl+S")} 可确认清空）`);
        }
      } else {
        const msg = isAppError(err) ? err.message : String(err);
        setMessage(`自动保存失败（${t.meta.path ? basename(t.meta.path) : "未命名"}）：${msg}`);
      }
    } finally {
      releaseSave(t);
    }
  };

  // ── 文件夹树 ──
  const buildDirNode = (dir: string, depth: number): HTMLElement => {
    const wrap = document.createElement("details");
    wrap.className = "tree-dir";
    wrap.open = depth === 0;
    const summary = document.createElement("summary");
    summary.textContent = basename(dir);
    summary.title = dir;
    wrap.appendChild(summary);
    const list = document.createElement("div");
    list.className = "tree-children";
    wrap.appendChild(list);

    let loaded = false;
    const load = async () => {
      if (loaded) return;
      loaded = true;
      try {
        const entries = await listDirectory(dir);
        renderEntries(entries, list);
      } catch (err) {
        setMessage(`读取目录失败：${String(err)}`);
      }
    };
    if (wrap.open) void load();
    wrap.addEventListener("toggle", () => {
      if (wrap.open) void load();
    });
    return wrap;
  };

  const renderEntries = (entries: DirEntryInfo[], container: HTMLElement) => {
    const skip = new Set(["node_modules", ".git", "target", "target-wasm", "dist", "assets"]);
    for (const e of entries) {
      if (e.isDir) {
        if (skip.has(e.name)) continue;
        container.appendChild(buildDirNode(e.path, 1));
      } else if (MD_RE.test(e.name)) {
        const a = document.createElement("a");
        a.className = "tree-file";
        a.textContent = e.name;
        a.href = "#";
        a.title = e.path;
        a.addEventListener("click", (ev) => {
          ev.preventDefault();
          void openPath(e.path);
        });
        container.appendChild(a);
      }
    }
  };

  const doOpenFolder = async () => {
    if (exitFlowRunning) return;
    const dir = await open({ directory: true, multiple: false });
    if (typeof dir !== "string") return;
    folderRoot = dir;
    filetree.innerHTML = "";
    filetree.appendChild(buildDirNode(dir, 0));
  };

  // ── 图片粘贴 / 拖入 ──
  // 未命名文档没有目录：macOS .app 的 CWD 是只读根目录，必须提示先保存
  interface ImageTarget {
    tabId: number;
    path: string;
    pos: number;
  }

  /** 捕获发起插入时的标签与插入点：异步写完图片后据此校验，不能插进别的文档。 */
  const captureImageTarget = (): ImageTarget | null => {
    const t = activeTab();
    if (!t?.meta.path) {
      setMessage(`请先保存文档（${formatShortcut("Ctrl+S")}）再插入图片`);
      return null;
    }
    return { tabId: t.id, path: t.meta.path, pos: editor.view.state.selection.main.head };
  };

  const insertImageLinkAtTarget = (target: ImageTarget, text: string): boolean => {
    const active = activeTab();
    if (
      !active ||
      !canInsertImageNow(target.tabId, target.path, active.id, active.meta.path)
    ) {
      setMessage(`图片已保存（${text}），但目标标签已切换或关闭，未插入链接`);
      return false;
    }
    const at = Math.max(0, Math.min(target.pos, editor.view.state.doc.length));
    editor.view.dispatch({
      changes: { from: at, insert: text },
      selection: { anchor: at + text.length },
    });
    target.pos = at + text.length;
    return true;
  };

  const onPaste = (e: ClipboardEvent) => {
    const files = e.clipboardData?.files;
    if (!files || files.length === 0) return;
    const file = Array.from(files).find((f) => f.type.startsWith("image/"));
    if (!file) return;
    e.preventDefault();
    const target = captureImageTarget();
    if (!target) return;
    void (async () => {
      try {
        const buf = await file.arrayBuffer();
        const saved = await saveImageBytes(
          target.path,
          arrayBufferToBase64(buf),
          file.name,
        );
        if (!insertImageLinkAtTarget(target, `![图片](${saved.relativePath})`)) return;
        setMessage(`已插入图片：${saved.relativePath}`);
      } catch (err) {
        setMessage(`图片保存失败：${String(err)}`);
      }
    })();
  };

  // ── 导出 ──
  const doExportHtml = async () => {
    const t = activeTab();
    if (!t) return;
    const target = await save({
      filters: [{ name: "HTML", extensions: ["html"] }],
      defaultPath: `${t.meta.path ? t.meta.path.replace(/\.[^.]+$/, "") : "未命名"}.html`,
    });
    if (!target) return;
    try {
      const n = await exportToHtmlFile(
        editor.getDoc(),
        t.meta.path ? basename(t.meta.path) : "未命名",
        target,
      );
      setMessage(`已导出 HTML（${n} 字节）`);
    } catch (err) {
      setMessage(`导出失败：${String(err)}`);
    }
  };

  const doExportPdf = async () => {
    const t = activeTab();
    if (!t) return;
    setMessage("正在准备打印…");
    try {
      await printToPdf(
        editor.getDoc(),
        t.meta.path ? basename(t.meta.path) : "未命名",
        t.meta.path,
      );
      setMessage("已打开打印面板，请选择「存储为 PDF」");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setMessage(`打印失败：${msg}`);
      // 状态栏一行不够显眼：用原生对话框明确提示失败原因
      void message(`导出 PDF 失败：${msg}`, {
        title: "导出 PDF 失败",
        kind: "error",
      }).catch(() => undefined);
    }
  };

  // ── 初始化编辑器 ──
  editor = createMainEditor(
    host,
    () => {
      const t = activeTab();
      if (t) {
        t.meta.dirty = true;
        t.editEpoch++;
        scheduleAutosave(t);
      }
      refreshChrome();
      renderTabs();
      refreshUndoButtons();
    },
    dark,
  );
  editor.onModel(updateOutline);
  editor.view.dom.addEventListener("paste", onPaste, true);

  // ── 撤销 / 重做按钮状态 ──
  const undoBtn = root.querySelector<HTMLButtonElement>("#btn-undo")!;
  const redoBtn = root.querySelector<HTMLButtonElement>("#btn-redo")!;
  const refreshUndoButtons = () => {
    if (!editor) return;
    const state = editor.getState();
    undoBtn.disabled = undoDepth(state) === 0;
    redoBtn.disabled = redoDepth(state) === 0;
  };

  void getCurrentWebview()
    .onDragDropEvent((event) => {
      if (event.payload.type !== "drop" || event.payload.paths.length === 0) return;
      const images = event.payload.paths.filter((p) => IMAGE_RE.test(p));
      const docs = event.payload.paths.filter((p) => !IMAGE_RE.test(p));
      if (docs.length > 0) {
        void openPath(docs[0]);
        return;
      }
      void (async () => {
        const target = captureImageTarget();
        if (!target) return;
        for (const img of images) {
          try {
            const saved = await copyImageToAssets(target.path, img);
            if (!insertImageLinkAtTarget(target, `![图片](${saved.relativePath})`)) return;
          } catch (err) {
            setMessage(`图片复制失败：${String(err)}`);
          }
        }
      })();
    })
    .catch((err) => setMessage(`拖放监听失败：${String(err)}`));

  // ── 工具栏 ──
  undoBtn.onclick = () => {
    cmd.undo(editor.view);
    editor.view.focus();
    refreshUndoButtons();
  };
  redoBtn.onclick = () => {
    cmd.redo(editor.view);
    editor.view.focus();
    refreshUndoButtons();
  };
  root.querySelector<HTMLButtonElement>("#btn-open")!.onclick = () => void doOpen();
  root.querySelector<HTMLButtonElement>("#btn-save")!.onclick = () => void doSave(false);
  root.querySelector<HTMLButtonElement>("#btn-save-as")!.onclick = () => void doSave(true);
  root.querySelector<HTMLButtonElement>("#btn-open-folder")!.onclick = () => void doOpenFolder();
  root.querySelector<HTMLButtonElement>("#btn-export-html")!.onclick = () => void doExportHtml();
  root.querySelector<HTMLButtonElement>("#btn-export-pdf")!.onclick = () => void doExportPdf();

  const focusCb = root.querySelector<HTMLInputElement>("#opt-focus")!;
  focusCb.onchange = () => appRoot.classList.toggle("focus-mode", focusCb.checked);
  const twCb = root.querySelector<HTMLInputElement>("#opt-typewriter")!;
  twCb.onchange = () => editor.setTypewriter(twCb.checked);

  const refreshRecent = () => {
    const list = loadRecent();
    recentSel.innerHTML = `<option value="">最近文件…</option>`;
    for (const p of list) {
      const opt = document.createElement("option");
      opt.value = p;
      opt.textContent = basename(p);
      opt.title = p;
      recentSel.appendChild(opt);
    }
  };
  refreshRecent();

  recentSel.onchange = () => {
    if (recentSel.value) void openPath(recentSel.value);
    recentSel.value = "";
  };

  // ── 新建 / 插入 / 菜单栏 / 右键菜单 ──
  const sidebarEl = root.querySelector<HTMLElement>("#sidebar")!;
  let sidebarVisible = true;
  const toggleSidebar = () => {
    sidebarVisible = !sidebarVisible;
    sidebarEl.style.display = sidebarVisible ? "" : "none";
  };
  const toggleFocus = () => {
    focusCb.checked = !focusCb.checked;
    appRoot.classList.toggle("focus-mode", focusCb.checked);
  };
  const toggleTypewriter = () => {
    twCb.checked = !twCb.checked;
    editor.setTypewriter(twCb.checked);
  };

  const doNewDoc = () => {
    if (exitFlowRunning) return;
    const t = newTab();
    activate(t.id);
    editor.view.focus();
    setMessage(`新建文档：输入内容后 ${formatShortcut("Ctrl+S")} 保存`);
  };

  const promptTableSize = (): Promise<{ cols: number; rows: number } | null> =>
    new Promise((resolve) => {
      const box = document.createElement("div");
      box.className = "modal";
      const h = document.createElement("h3");
      h.textContent = "插入表格";
      const body = document.createElement("div");
      body.className = "modal-body size-row";
      const makeField = (labelText: string, value: number, min: number, max: number) => {
        const label = document.createElement("label");
        const span = document.createElement("span");
        span.textContent = labelText;
        const input = document.createElement("input");
        input.type = "number";
        input.className = "modal-input";
        input.min = String(min);
        input.max = String(max);
        input.value = String(value);
        label.append(span, input);
        body.appendChild(label);
        return input;
      };
      const colsInput = makeField("列数（1–10）", 2, 1, 10);
      const rowsInput = makeField("行数（含表头，2–30）", 2, 2, 30);
      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "取消";
      const ok = document.createElement("button");
      ok.type = "button";
      ok.textContent = "插入";
      ok.className = "primary";
      actions.append(cancel, ok);
      box.append(h, body, actions);
      const mask = document.createElement("div");
      mask.className = "modal-mask";
      mask.appendChild(box);
      document.body.appendChild(mask);
      let done = false;
      const finish = (value: { cols: number; rows: number } | null) => {
        if (done) return;
        done = true;
        mask.remove();
        document.removeEventListener("keydown", onKey, true);
        resolve(value);
      };
      const submit = () => {
        const cols = Number.parseInt(colsInput.value, 10);
        const rows = Number.parseInt(rowsInput.value, 10);
        finish(clampTableSize(Number.isFinite(cols) ? cols : 2, Number.isFinite(rows) ? rows : 2));
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Enter") {
          e.preventDefault();
          submit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(null);
        }
      };
      document.addEventListener("keydown", onKey, true);
      cancel.addEventListener("click", () => finish(null));
      ok.addEventListener("click", submit);
      mask.addEventListener("mousedown", (e) => {
        if (e.target === mask) finish(null);
      });
      colsInput.focus();
      colsInput.select();
    });

  const insertTableSized = (cols: number, rows: number) => {
    const size = clampTableSize(cols, rows);
    const pos = cmd.insertBlockSnippet(editor.view, buildTableSnippet(size.cols, size.rows));
    setMessage(
      `已插入 ${size.rows} 行 × ${size.cols} 列表格：点击单元格编辑，右键可增删行列`,
    );
    focusTableWidgetSoon(editor.view, pos);
  };

  const doInsertTable = async () => {
    if (exitFlowRunning) return;
    const size = await promptTableSize();
    if (size) insertTableSized(size.cols, size.rows);
  };

  const doInsertImage = async () => {
    if (exitFlowRunning) return;
    const target = captureImageTarget();
    if (!target) return;
    const selected = await open({
      multiple: false,
      directory: false,
      filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"] }],
    });
    if (typeof selected !== "string") return;
    try {
      const saved = await copyImageToAssets(target.path, selected);
      if (!insertImageLinkAtTarget(target, `![图片](${saved.relativePath})`)) return;
      setMessage(`已插入图片：${saved.relativePath}`);
    } catch (err) {
      setMessage(`图片插入失败：${String(err)}`);
    }
  };

  const activeTableCell = (): HTMLElement | null => {
    const active = document.activeElement as HTMLElement | null;
    return (active?.closest?.(".cm-md-cell") as HTMLElement | null) ?? null;
  };

  /** 菜单「剪切/复制」：不依赖按钮焦点，直接按编辑器/单元格选区读写剪贴板。 */
  const copyOrCut = async (cut: boolean): Promise<void> => {
    const cell = activeTableCell();
    if (cell) {
      const selection = window.getSelection();
      const text = selection?.toString() ?? "";
      if (!text) {
        setMessage("没有选中内容");
        return;
      }
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        setMessage("复制失败：剪贴板不可用");
        return;
      }
      if (cut) {
        selection?.deleteFromDocument();
        // 触发单元格 input，让 setCell/markModified 同步到 rows
        cell.dispatchEvent(new Event("input", { bubbles: true }));
      }
      setMessage(cut ? "已剪切" : "已复制");
      return;
    }
    const view = editor.view;
    const sel = view.state.selection.main;
    if (sel.empty) {
      setMessage("没有选中内容");
      return;
    }
    const text = view.state.sliceDoc(sel.from, sel.to);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      setMessage("复制失败：剪贴板不可用");
      return;
    }
    if (cut) {
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: "" },
        selection: { anchor: sel.from },
        userEvent: "delete.cut",
      });
    }
    view.focus();
    setMessage(cut ? "已剪切" : "已复制");
  };

  const pasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text) return;
      // 表格单元格内粘贴到当前光标，而不是 CM 里过期的选区
      if (activeTableCell()) {
        document.execCommand("insertText", false, text);
        return;
      }
      editor.insertAtCursor(text);
    } catch {
      setMessage(`剪贴板不可用，请用 ${formatShortcut("Ctrl+V")} 粘贴`);
    }
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setMessage("已复制");
    } catch {
      setMessage("复制失败");
    }
  };

  const showModal = (box: HTMLElement): (() => void) => {
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    mask.appendChild(box);
    document.body.appendChild(mask);
    const close = () => {
      mask.remove();
      document.removeEventListener("keydown", onKey, true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    };
    document.addEventListener("keydown", onKey, true);
    mask.addEventListener("mousedown", (e) => {
      if (e.target === mask) close();
    });
    return close;
  };

  const promptText = (title: string, initial = "", placeholder = ""): Promise<string | null> =>
    new Promise((resolve) => {
      const box = document.createElement("div");
      box.className = "modal";
      const h = document.createElement("h3");
      h.textContent = title;
      const input = document.createElement("input");
      input.className = "modal-input";
      input.value = initial;
      input.placeholder = placeholder;
      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "取消";
      const ok = document.createElement("button");
      ok.type = "button";
      ok.textContent = "确定";
      ok.className = "primary";
      actions.append(cancel, ok);
      box.append(h, input, actions);
      const mask = document.createElement("div");
      mask.className = "modal-mask";
      mask.appendChild(box);
      document.body.appendChild(mask);
      let done = false;
      const finish = (value: string | null) => {
        if (done) return;
        done = true;
        mask.remove();
        document.removeEventListener("keydown", onKey, true);
        resolve(value);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Enter") {
          e.preventDefault();
          finish(input.value);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(null);
        }
      };
      cancel.addEventListener("click", () => finish(null));
      ok.addEventListener("click", () => finish(input.value));
      mask.addEventListener("mousedown", (e) => {
        if (e.target === mask) finish(null);
      });
      document.addEventListener("keydown", onKey, true);
      input.focus();
      input.select();
    });

  const showInfo = (title: string, bodyHtml: string) => {
    const box = document.createElement("div");
    box.className = "modal";
    const h = document.createElement("h3");
    h.textContent = title;
    const body = document.createElement("div");
    body.className = "modal-body";
    body.innerHTML = bodyHtml;
    const actions = document.createElement("div");
    actions.className = "modal-actions";
    const ok = document.createElement("button");
    ok.type = "button";
    ok.textContent = "关闭";
    ok.className = "primary";
    actions.appendChild(ok);
    box.append(h, body, actions);
    const close = showModal(box);
    ok.addEventListener("click", close);
    ok.focus();
  };

  const shortcutsHtml = formatShortcut(`<table>
    <tr><td>新建文档 / 打开 / 保存 / 另存为</td><td>Ctrl+N / Ctrl+O / Ctrl+S / Ctrl+Shift+S</td></tr>
    <tr><td>关闭标签</td><td>Ctrl+W</td></tr>
    <tr><td>查找 / 替换</td><td>Ctrl+F / ${REPLACE_SHORTCUT}</td></tr>
    <tr><td>加粗 / 斜体 / 删除线 / 行内代码</td><td>Ctrl+B / Ctrl+I / Ctrl+Shift+X / ${INLINE_CODE_SHORTCUT}</td></tr>
    <tr><td>链接</td><td>Ctrl+K</td></tr>
    <tr><td>标题 1–6 / 正文</td><td>Ctrl+1…6 / Ctrl+0</td></tr>
    <tr><td>引用</td><td>${QUOTE_SHORTCUT}</td></tr>
    <tr><td>代码块 / 表格</td><td>Ctrl+Shift+K / Ctrl+Shift+T</td></tr>
    <tr><td>源码模式</td><td>Ctrl+/</td></tr>
    <tr><td>撤销 / 重做</td><td>Ctrl+Z / Ctrl+Shift+Z</td></tr>
  </table>`);

  const showShortcuts = () => showInfo("快捷键", shortcutsHtml);

  const showAbout = async () => {
    let version = "0.1.3";
    try {
      version = await getVersion();
    } catch {
      /* 浏览器调试环境无 Tauri API 时用回退值 */
    }
    showInfo(
      "关于 mdwell",
      `<p><strong>mdwell</strong> v${version}</p>
       <p>Rust + Tauri 2 + CodeMirror 6 的轻量 Markdown 编辑器。</p>
       <p>原始 Markdown 是唯一数据源；所见即所得只影响显示，保存写回原编码。</p>`,
    );
  };

  const refreshTree = () => {
    if (!folderRoot) return;
    filetree.innerHTML = "";
    filetree.appendChild(buildDirNode(folderRoot, 0));
  };

  const doNewFileIn = async (dir: string) => {
    const name = await promptText("新建 Markdown 文件", "未命名.md", "输入文件名");
    if (name === null) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    if (/[\\/:*?"<>|]/.test(trimmed)) {
      setMessage("文件名包含非法字符");
      return;
    }
    const fileName = /\.(md|markdown|txt)$/i.test(trimmed) ? trimmed : `${trimmed}.md`;
    const full = joinPath(dir, fileName, detectSep(dir));
    try {
      if (await pathExists(full)) {
        setMessage(`文件已存在：${fileName}`);
        return;
      }
      await writeTextFile({
        path: full,
        content: "",
        encoding: "UTF-8",
        bom: false,
        eol: "lf",
        expected: null,
        allowEmpty: true,
      });
      await openPath(full);
      setMessage(`已新建：${fileName}`);
      refreshTree();
    } catch (err) {
      setMessage(`新建失败：${String(err)}`);
    }
  };

  const closeOtherTabs = async (keepId: number): Promise<void> => {
    if (closingOthers || exitFlowRunning) return;
    closingOthers = true;
    try {
      // 活动标签也可能在关闭之列：先回写表格防抖，避免无提示丢修改
      if (activeId !== keepId && editor) editor.flushPendingEdits();
      for (const t of [...tabs]) {
        if (t.id === keepId) continue;
        if (!tabs.includes(t)) continue;
        if (exitFlowRunning) break;
        if (closingTabs.has(t.id)) continue;
        const name = t.meta.path ? basename(t.meta.path) : "未命名";
        if (t.meta.dirty) {
          // 弹窗前暂停自动保存，取消关闭时再恢复
          if (t.saveTimer !== undefined) {
            window.clearTimeout(t.saveTimer);
            t.saveTimer = undefined;
          }
          let ok = false;
          closingTabs.add(t.id);
          try {
            ok = await confirm(`「${name}」有未保存修改，确定关闭？`, {
              title: "关闭其他标签",
              kind: "warning",
              okLabel: "关闭",
              cancelLabel: "取消",
            });
          } catch {
            ok = false;
          } finally {
            closingTabs.delete(t.id);
          }
          if (!ok || exitFlowRunning) {
            if (tabs.includes(t) && t.meta.dirty && !t.meta.conflict && t.saveTimer === undefined) {
              scheduleAutosave(t);
            }
            continue;
          }
        }
        const idx = tabs.findIndex((x) => x.id === t.id);
        if (idx < 0) continue;
        if (t.saveTimer !== undefined) window.clearTimeout(t.saveTimer);
        tabs.splice(idx, 1);
      }
      if (!tabs.some((t) => t.id === keepId)) return;
      if (activeId !== keepId) {
        // 只有原活动标签确实已被关闭才清空 activeId；
        // 若用户取消了关闭活动标签，保留它，让 activate() 内的 persistActive 正常落存。
        if (!tabs.some((t) => t.id === activeId)) activeId = -1;
        activate(keepId);
      } else {
        renderTabs();
        refreshChrome();
      }
    } finally {
      closingOthers = false;
    }
  };

  const confirmExit = (name: string): Promise<"save" | "discard" | "cancel"> =>
    new Promise((resolve) => {
      const box = document.createElement("div");
      box.className = "modal";
      const h = document.createElement("h3");
      h.textContent = "未保存的修改";
      const p = document.createElement("p");
      p.className = "modal-body";
      p.textContent = `「${name}」有未保存的修改。关闭前要保存吗？`;
      const actions = document.createElement("div");
      actions.className = "modal-actions exit-actions";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "取消";
      const discard = document.createElement("button");
      discard.type = "button";
      discard.textContent = "不保存";
      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.textContent = "保存";
      saveBtn.className = "primary";
      actions.append(cancel, discard, saveBtn);
      box.append(h, p, actions);
      const mask = document.createElement("div");
      mask.className = "modal-mask exit-modal";
      mask.appendChild(box);
      document.body.appendChild(mask);
      let done = false;
      const finish = (v: "save" | "discard" | "cancel") => {
        if (done) return;
        done = true;
        mask.remove();
        document.removeEventListener("keydown", onKey, true);
        resolve(v);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          e.preventDefault();
          finish("cancel");
        } else if (e.key === "Enter") {
          e.preventDefault();
          finish("save");
        }
      };
      cancel.addEventListener("click", () => finish("cancel"));
      discard.addEventListener("click", () => finish("discard"));
      saveBtn.addEventListener("click", () => finish("save"));
      mask.addEventListener("mousedown", (e) => {
        if (e.target === mask) finish("cancel");
      });
      document.addEventListener("keydown", onKey, true);
      saveBtn.focus();
    });

  const saveTabFully = async (t: Tab): Promise<boolean> => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const ok = await doSave(false, t);
      if (!ok) return false;
      if (!t.meta.dirty) return true;
    }
    return !t.meta.dirty;
  };
  const requestExit = async () => {
    // 与关闭标签确认互斥：对话框进行中时拒绝并发，避免两套确认框操作同一批标签
    if (exitFlowRunning || closingOthers || closingTabs.size > 0) return;
    exitFlowRunning = true;
    if (editor) editor.setEditable(false);
    // 用户本次退出流程里选择「不保存」的标签：取消退出后不应又被自动保存写盘
    const discarded = new Set<number>();
    let exiting = false;
    try {
      // 检查 dirty 前先回写表格防抖，否则 350ms 内的修改会被判定为「无修改」直接退出
      if (editor) editor.flushPendingEdits();
      for (const t of [...tabs]) {
        // 等待确认期间标签可能已被关闭
        if (!tabs.includes(t)) continue;
        if (!t.meta.dirty) continue;
        const name = t.meta.path ? basename(t.meta.path) : "未命名";
        if (t.id !== activeId) activate(t.id, true);
        const choice = await confirmExit(name);
        if (choice === "cancel") return;
        if (choice === "discard") {
          discarded.add(t.id);
          // 清掉旧自动保存定时器：取消退出后它不能在退出标志复位后悄悄写盘
          if (t.saveTimer !== undefined) {
            window.clearTimeout(t.saveTimer);
            t.saveTimer = undefined;
          }
          continue;
        }
        if (!(await saveTabFully(t))) {
          // 不覆盖 doSave 给出的具体失败原因
          if (!(msgEl.textContent ?? "").includes("失败")) {
            setMessage("退出已取消：仍有未保存的修改");
          }
          return;
        }
      }
      // 最终核对：flush 后按标签（ID/dirty，editEpoch 变化会置 dirty）再查一遍，
      // 防止确认期间出现漏网的新修改（新建/切换/编辑已被禁止，这里是兜底）
      if (editor) editor.flushPendingEdits();
      const leftover = tabs.filter((t) => t.meta.dirty && !discarded.has(t.id));
      if (leftover.length > 0) {
        setMessage("退出已取消：仍有未保存的修改");
        return;
      }
      await (isMac ? invoke("exit_app") : getCurrentWindow().destroy());
      exiting = true;
    } finally {
      exitFlowRunning = false;
      if (editor) editor.setEditable(true);
      // 取消退出后处理退出期间排队的 Finder/拖放打开请求
      if (!exiting) {
        for (const p of pendingOpen.splice(0)) void openPath(p);
      } else {
        pendingOpen.length = 0;
      }
      // 取消退出/保存失败后，恢复退出期间被暂停的自动保存
      for (const t of tabs) {
        if (discarded.has(t.id)) continue;
        restoreAutosave(t);
      }
    }
  };

  const menus: MenuDef[] = [
    {
      label: "文件",
      items: [
        { label: "新建", shortcut: "Ctrl+N", run: doNewDoc },
        { label: "打开…", shortcut: "Ctrl+O", run: doOpen },
        { label: "打开文件夹…", run: doOpenFolder },
        "sep",
        { label: "保存", shortcut: "Ctrl+S", run: () => doSave(false) },
        { label: "另存为…", shortcut: "Ctrl+Shift+S", run: () => doSave(true) },
        "sep",
        { label: "导出 HTML…", run: doExportHtml },
        { label: "导出 PDF（打印）…", run: doExportPdf },
        "sep",
        {
          label: "关闭标签",
          shortcut: "Ctrl+W",
          run: () => {
            const t = activeTab();
            if (t) void closeTab(t.id);
          },
        },
        {
          label: "退出",
          run: requestExit,
        },
      ],
    },
    {
      label: "编辑",
      items: [
        { label: "撤销", shortcut: "Ctrl+Z", run: () => void cmd.undo(editor.view) },
        { label: "重做", shortcut: "Ctrl+Shift+Z", run: () => void cmd.redo(editor.view) },
        "sep",
        { label: "剪切", shortcut: "Ctrl+X", run: () => void copyOrCut(true) },
        { label: "复制", shortcut: "Ctrl+C", run: () => void copyOrCut(false) },
        { label: "粘贴", shortcut: "Ctrl+V", run: pasteFromClipboard },
        "sep",
        { label: "查找…", shortcut: "Ctrl+F", run: () => cmd.openFind(editor.view) },
        { label: "替换…", shortcut: REPLACE_SHORTCUT, run: () => cmd.openFind(editor.view) },
        "sep",
        { label: "全选", shortcut: "Ctrl+A", run: () => void cmd.selectAll(editor.view) },
      ],
    },
    {
      label: "段落",
      items: [
        ...[1, 2, 3, 4, 5, 6].map((n) => ({
          label: `标题 ${n}`,
          shortcut: `Ctrl+${n}`,
          run: () => cmd.setHeading(editor.view, n),
        })),
        { label: "正文", shortcut: "Ctrl+0", run: () => cmd.setHeading(editor.view, 0) },
        "sep",
        { label: "引用", shortcut: QUOTE_SHORTCUT, run: () => cmd.toggleQuote(editor.view) },
        { label: "无序列表", run: () => cmd.toggleList(editor.view, "-") },
        { label: "有序列表", run: () => cmd.toggleList(editor.view, "1.") },
        { label: "任务列表", run: () => cmd.toggleList(editor.view, "- [ ]") },
        "sep",
        { label: "代码块", shortcut: "Ctrl+Shift+K", run: () => cmd.insertCodeBlock(editor.view) },
        { label: "表格", shortcut: "Ctrl+Shift+T", run: doInsertTable },
        { label: "数学公式块", run: () => cmd.insertMathBlock(editor.view) },
        { label: "分割线", run: () => cmd.insertHr(editor.view) },
      ],
    },
    {
      label: "格式",
      items: [
        { label: "加粗", shortcut: "Ctrl+B", run: () => cmd.wrapSelection(editor.view, "**", "**") },
        { label: "斜体", shortcut: "Ctrl+I", run: () => cmd.wrapSelection(editor.view, "*", "*") },
        { label: "删除线", shortcut: "Ctrl+Shift+X", run: () => cmd.wrapSelection(editor.view, "~~", "~~") },
        { label: "行内代码", shortcut: INLINE_CODE_SHORTCUT, run: () => cmd.wrapSelection(editor.view, "`", "`") },
        "sep",
        { label: "链接", shortcut: "Ctrl+K", run: () => cmd.insertLink(editor.view) },
        { label: "图片…", run: doInsertImage },
      ],
    },
    {
      label: "视图",
      items: [
        {
          label: "源码模式",
          shortcut: "Ctrl+/",
          checked: () => editor.isSourceMode(),
          run: () => {
            editor.toggleSourceMode();
          },
        },
        "sep",
        { label: "专注模式", checked: () => focusCb.checked, run: toggleFocus },
        { label: "打字机模式", checked: () => twCb.checked, run: toggleTypewriter },
        "sep",
        { label: "显示侧栏", checked: () => sidebarVisible, run: toggleSidebar },
      ],
    },
    {
      label: "帮助",
      items: [
        { label: "快捷键…", run: showShortcuts },
        { label: "关于 mdwell…", run: showAbout },
      ],
    },
  ];
  createMenuBar(root.querySelector<HTMLElement>("#menubar")!, menus);

  // 原生关闭（标题栏 X / Alt+F4）与菜单退出统一走保存确认
  void getCurrentWindow()
    .onCloseRequested(async (event) => {
      event.preventDefault();
      await requestExit();
    })
    .catch(() => undefined);
  void listen("app-close-requested", () => {
    void requestExit();
  }).catch(() => undefined);
  // macOS 原生菜单的「关闭标签 ⌘W」：原生菜单不再绑 close_window，改发此事件
  void listen("close-tab", () => {
    const t = activeTab();
    if (t) void closeTab(t.id);
  }).catch(() => undefined);
  // 输入框/文本域（查找替换、表格尺寸对话框等）里的 ⌘Z/⌘A 作用于输入框自己，不动编辑器
  const focusedPlainInput = (): HTMLInputElement | HTMLTextAreaElement | null => {
    const a = document.activeElement;
    if (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement) return a;
    return null;
  };
  // macOS 原生 Edit 菜单的撤销/重做（自定义项）：显式执行 CM 历史
  void listen("app-undo", () => {
    if (!editor || exitFlowRunning) return;
    if (focusedPlainInput()) {
      document.execCommand("undo");
      return;
    }
    editor.flushPendingEdits();
    cmd.undo(editor.view);
    editor.view.focus();
    refreshUndoButtons();
  }).catch(() => undefined);
  void listen("app-redo", () => {
    if (!editor || exitFlowRunning) return;
    if (focusedPlainInput()) {
      document.execCommand("redo");
      return;
    }
    editor.flushPendingEdits();
    cmd.redo(editor.view);
    editor.view.focus();
    refreshUndoButtons();
  }).catch(() => undefined);
  // 原生菜单「全选」：表格单元格内转成单元格自己的 ⌘A（两段式选整表）
  void listen("app-select-all", () => {
    if (exitFlowRunning) return;
    const plain = focusedPlainInput();
    if (plain) {
      plain.select();
      return;
    }
    const active = document.activeElement as HTMLElement | null;
    const cell = active?.closest?.(".cm-md-cell") as HTMLElement | null;
    if (cell) {
      cell.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "a",
          metaKey: isMac,
          ctrlKey: !isMac,
          bubbles: true,
          cancelable: true,
        }),
      );
      return;
    }
    cmd.selectAll(editor.view);
    editor.view.focus();
  }).catch(() => undefined);

  // 编辑器右键菜单
  editor.view.dom.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    try {
      const sel = editor.view.state.selection.main;
      const pos = editor.view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos != null && (sel.empty || pos < sel.from || pos > sel.to)) {
        editor.view.dispatch({ selection: { anchor: pos } });
      }
    } catch {
      /* 坐标不在文档上时保持当前选区 */
    }
    showContextMenu(e.clientX, e.clientY, [
      { label: "撤销", shortcut: "Ctrl+Z", run: () => void cmd.undo(editor.view) },
      { label: "重做", shortcut: "Ctrl+Shift+Z", run: () => void cmd.redo(editor.view) },
      "sep",
      { label: "剪切", shortcut: "Ctrl+X", run: () => void copyOrCut(true) },
      { label: "复制", shortcut: "Ctrl+C", run: () => void copyOrCut(false) },
      { label: "粘贴", shortcut: "Ctrl+V", run: pasteFromClipboard },
      "sep",
      { label: "插入表格", shortcut: "Ctrl+Shift+T", run: doInsertTable },
      { label: "插入图片…", run: doInsertImage },
      { label: "插入链接", shortcut: "Ctrl+K", run: () => cmd.insertLink(editor.view) },
      "sep",
      { label: "加粗", shortcut: "Ctrl+B", run: () => cmd.wrapSelection(editor.view, "**", "**") },
      { label: "斜体", shortcut: "Ctrl+I", run: () => cmd.wrapSelection(editor.view, "*", "*") },
      { label: "删除线", shortcut: "Ctrl+Shift+X", run: () => cmd.wrapSelection(editor.view, "~~", "~~") },
      { label: "行内代码", shortcut: INLINE_CODE_SHORTCUT, run: () => cmd.wrapSelection(editor.view, "`", "`") },
      "sep",
      { label: "标题 1", shortcut: "Ctrl+1", run: () => cmd.setHeading(editor.view, 1) },
      { label: "正文", shortcut: "Ctrl+0", run: () => cmd.setHeading(editor.view, 0) },
      { label: "引用", run: () => cmd.toggleQuote(editor.view) },
      { label: "无序列表", run: () => cmd.toggleList(editor.view, "-") },
      { label: "有序列表", run: () => cmd.toggleList(editor.view, "1.") },
      { label: "代码块", run: () => cmd.insertCodeBlock(editor.view) },
      "sep",
      {
        label: "源码模式",
        shortcut: "Ctrl+/",
        checked: () => editor.isSourceMode(),
        run: () => {
          editor.toggleSourceMode();
        },
      },
    ]);
  });

  // 标签右键菜单
  tabbar.addEventListener("contextmenu", (e) => {
    const tabEl = (e.target as HTMLElement).closest<HTMLElement>(".tab");
    if (!tabEl) return;
    e.preventDefault();
    const id = Number(tabEl.dataset.tabId);
    const t = tabs.find((x) => x.id === id);
    showContextMenu(e.clientX, e.clientY, [
      { label: "关闭", shortcut: "Ctrl+W", run: () => closeTab(id) },
      { label: "关闭其他", run: () => closeOtherTabs(id) },
      {
        label: "复制文件路径",
        disabled: !t?.meta.path,
        run: () => {
          if (t?.meta.path) void copyText(t.meta.path);
        },
      },
    ]);
  });

  // 文件树右键菜单
  filetree.addEventListener("contextmenu", (e) => {
    const target = e.target as HTMLElement;
    const fileLink = target.closest<HTMLElement>(".tree-file");
    const dirWrap = target.closest<HTMLDetailsElement>(".tree-dir");
    if (!fileLink && !dirWrap && !folderRoot) return;
    e.preventDefault();
    if (fileLink) {
      const p = fileLink.title;
      showContextMenu(e.clientX, e.clientY, [
        { label: "打开", run: () => void openPath(p) },
        { label: "复制路径", run: () => void copyText(p) },
      ]);
      return;
    }
    const dir = dirWrap?.querySelector("summary")?.title || folderRoot || "";
    showContextMenu(e.clientX, e.clientY, [
      { label: "新建 Markdown 文件…", run: () => void doNewFileIn(dir) },
      { label: "刷新", run: refreshTree },
    ]);
  });

  document.addEventListener("keydown", (e) => {
    // macOS 用 ⌘、Windows/Linux 用 Ctrl；避免 ⌃N/⌃O 这类 Cocoa 光标键误触发
    // 退出确认期间禁用应用级快捷键（新建/打开/保存/插入等），只允许对话框自身按键
    if (exitFlowRunning) return;
    const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!mod) return;
    const k = e.key.toLowerCase();
    const plain = !e.shiftKey && !e.altKey;
    if (k === "n" && plain) {
      e.preventDefault();
      doNewDoc();
    } else if (k === "o" && plain) {
      e.preventDefault();
      void doOpen();
    } else if (k === "s" && !e.altKey) {
      e.preventDefault();
      void doSave(e.shiftKey);
    } else if (k === "t" && e.shiftKey && !e.altKey) {
      // ⌘⇧T：先选行列数再插入，与菜单「段落 > 表格」同一入口
      e.preventDefault();
      void doInsertTable();
    } else if (k === "w" && plain && !isMac) {
      // macOS 的 ⌘W 由原生菜单「关闭标签」处理，这里不再重复，避免一次按键关两个标签
      e.preventDefault();
      const t = activeTab();
      if (t) void closeTab(t.id);
    } else if (isMac && e.metaKey && e.altKey && e.code === "KeyF") {
      // macOS 上 ⌘H 是系统「隐藏应用」，替换改用 ⌘⌥F（Option 会改变 e.key，按 e.code 判断）
      e.preventDefault();
      cmd.openFind(editor.view);
    } else if (!isMac && e.ctrlKey && !e.shiftKey && !e.altKey && k === "h") {
      e.preventDefault();
      cmd.openFind(editor.view);
    }
  });

  // 初始空标签
  const first = newTab();
  activeId = -1;
  activate(first.id);
  setMessage(formatShortcut("就绪：Ctrl+O 打开，Ctrl+S 保存，Ctrl+/ 源码模式"));
  editor.view.focus();
  refreshUndoButtons();

  // 文件关联 / 命令行启动
  void startupFile()
    .then((p) => {
      if (p) void openPath(p);
    })
    .catch(() => undefined);
  // 先等 Rust 侧注册好 open-file 监听，再取走冷启动期间暂存的文件：
  // Finder 双击启动时 RunEvent::Opened 早于前端就绪，直接 emit 会丢文件。
  void (async () => {
    try {
      await listen<string>("open-file", (event) => {
        if (event.payload) void openPath(event.payload);
      });
    } catch {
      /* 浏览器调试环境无 Tauri API */
    }
    try {
      const pending = await invoke<string[]>("take_pending_files");
      for (const p of pending) await openPath(p);
    } catch {
      /* 旧版后端无此命令时忽略 */
    }
  })();

  // 开发/自动化测试钩子（仅 dev 构建存在）
  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>).__mdwell = {
      openPath,
      save: (saveAs = false) => doSave(saveAs),
      closeTab,
      getDoc: () => editor.getDoc(),
      state: () => activeTab()?.meta ?? defaultMeta(null),
      tabs: () => tabs.map((t) => ({ id: t.id, path: t.meta.path, dirty: t.meta.dirty })),
      activeId: () => activeId,
      setCursor: (pos: number) =>
        editor.view.dispatch({
          selection: { anchor: Math.min(pos, editor.view.state.doc.length) },
        }),
      docLength: () => editor.view.state.doc.length,
      toggleSource: () => editor.toggleSourceMode(),
      model: () => editor.getModel(),
      blockDecos: () => editor.blockDecoCount(),
      scrollTo: (pos: number) => editor.scrollTo(pos),
      type: (text: string) => editor.insertText(text),
      insertAtCursor: (text: string) => editor.insertAtCursor(text),
      newDoc: () => doNewDoc(),
      insertTable: (cols = 2, rows = 2) => insertTableSized(cols, rows),
      openFolder: (dir: string) => {
        folderRoot = dir;
        filetree.innerHTML = "";
        filetree.appendChild(buildDirNode(dir, 0));
      },
      insertImageFromPath: async (sourcePath: string) => {
        const saved = await copyImageToAssets(activeTab()?.meta.path ?? null, sourcePath);
        editor.insertAtCursor(`![图片](${saved.relativePath})`);
        return saved.relativePath;
      },
      activateTab: (id: number) => activate(id),
      selection: () => ({
        from: editor.view.state.selection.main.from,
        to: editor.view.state.selection.main.to,
      }),
      selectRange: (from: number, to: number) =>
        editor.view.dispatch({ selection: { anchor: from, head: to } }),
      exportHtmlPreview: async () => {
        const { buildExportHtml } = await import("./export/exporter");
        return buildExportHtml(editor.getDoc(), "预览");
      },
      undo: () => void cmd.undo(editor.view),
      redo: () => void cmd.redo(editor.view),
      status: () => msgEl.textContent ?? "",
      setSaveFault: (opts: { delayMs?: number; failNext?: boolean }) => {
        if (typeof opts.delayMs === "number") testFault.delayMs = opts.delayMs;
        if (typeof opts.failNext === "boolean") testFault.failNext = opts.failNext;
        return { ...testFault };
      },
      exportHtmlToFile: async (path: string) => {
        const t = activeTab();
        return exportToHtmlFile(
          editor.getDoc(),
          t?.meta.path ? basename(t.meta.path) : "未命名",
          path,
        );
      },
    };
  }
}
