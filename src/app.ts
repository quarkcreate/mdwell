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
import {
  formatNumber,
  getLang,
  LANG_META,
  onLangChange,
  setLang,
  SUPPORTED_LANGS,
  t as tr,
  type Lang,
} from "./i18n";
import { errorText, warningText } from "./i18n/messages";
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
        <button id="btn-undo" type="button" title="${formatShortcut("Ctrl+Z")}">${tr("toolbar.undo")}</button>
        <button id="btn-redo" type="button" title="${formatShortcut("Ctrl+Shift+Z")}">${tr("toolbar.redo")}</button>
        <span class="toolbar-sep"></span>
        <button id="btn-open" type="button" title="${formatShortcut("Ctrl+O")}">${tr("toolbar.open")}</button>
        <button id="btn-save" type="button" title="${formatShortcut("Ctrl+S")}">${tr("toolbar.save")}</button>
        <button id="btn-save-as" type="button" title="${formatShortcut("Ctrl+Shift+S")}">${tr("toolbar.saveAs")}</button>
        <span class="toolbar-sep"></span>
        <button id="btn-open-folder" type="button">${tr("toolbar.openFolder")}</button>
        <span class="toolbar-sep"></span>
        <button id="btn-export-html" type="button">${tr("toolbar.exportHtml")}</button>
        <button id="btn-export-pdf" type="button">${tr("toolbar.exportPdf")}</button>
        <span class="toolbar-sep"></span>
        <label class="tool-toggle"><input type="checkbox" id="opt-focus" /> <span id="lbl-focus">${tr("toolbar.focus")}</span></label>
        <label class="tool-toggle"><input type="checkbox" id="opt-typewriter" /> <span id="lbl-typewriter">${tr("toolbar.typewriter")}</span></label>
        <span class="toolbar-sep"></span>
        <select id="recent-select" title="${tr("toolbar.recent")}"><option value="">${tr("toolbar.recent")}</option></select>
        <span id="doc-title" class="doc-title">${tr("common.untitled")}</span>
        <span id="status-msg" class="status-msg"></span>
      </div>
      <div class="tabbar" id="tabbar"></div>
      <div class="main-row">
        <aside class="sidebar" id="sidebar">
          <div class="sidebar-section">
            <div class="sidebar-title" id="sidebar-files">${tr("sidebar.files")}</div>
            <div id="filetree" class="filetree">${tr("sidebar.noFolder")}</div>
          </div>
          <div class="sidebar-section">
            <div class="sidebar-title" id="sidebar-outline">${tr("sidebar.outline")}</div>
            <nav id="outline"></nav>
          </div>
        </aside>
        <div class="editor-host"></div>
      </div>
      <div class="statusbar">
        <span id="status-left">${tr("common.untitled")}</span>
        <span id="status-right"></span>
      </div>
    </div>`;

  // 尽早把当前语言同步给 Rust，让 macOS 原生菜单按语言重建
  void invoke("set_language", { lang: getLang() }).catch(() => undefined);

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
    // 长语言（de/ru/pt-BR）下状态消息可能被省略号截断，悬停可看全文
    msgEl.title = text;
  };

  const refreshChrome = () => {
    const t = activeTab();
    if (!t) return;
    const name = t.meta.path ? basename(t.meta.path) : tr("common.untitled");
    titleEl.textContent = `${t.meta.dirty ? "● " : ""}${name}`;
    leftEl.textContent = `${t.meta.path ?? tr("common.untitled")} · ${t.meta.encoding}${t.meta.bom ? " (BOM)" : ""} · ${t.meta.eol.toUpperCase()}`;
    leftEl.title = leftEl.textContent;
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
      label.textContent = `${t.meta.dirty ? "● " : ""}${t.meta.path ? basename(t.meta.path) : tr("common.untitled")}`;
      label.title = t.meta.path ?? tr("common.untitled");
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
    rightEl.textContent = tr("sidebar.stats", {
      words: formatNumber(s.words),
      chars: formatNumber(s.chars),
      paras: formatNumber(s.paragraphs),
      headings: formatNumber(model.outline.length),
    });
    rightEl.title = rightEl.textContent;
    outlineEl.innerHTML = "";
    for (const h of model.outline) {
      const a = document.createElement("a");
      a.className = `outline-item outline-h${h.level}`;
      a.textContent = h.text || tr("common.noHeading");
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
    setMessage(t.meta.conflict ? tr("status.conflict") : "");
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
    const saveLabel = tr("common.save");
    const dontSaveLabel = tr("common.dontSave");
    try {
      const res = await message(tr("dialogs.closeTabMessage", { name }), {
        title: tr("dialogs.closeTabTitle"),
        kind: "warning",
        buttons: { yes: saveLabel, no: dontSaveLabel, cancel: tr("common.cancel") },
      });
      if (res === saveLabel) return "save";
      if (res === dontSaveLabel) return "discard";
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
    const name = t.meta.path ? basename(t.meta.path) : tr("common.untitled");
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
            setMessage(tr("status.closingCanceledNewEdit"));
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
        const texts = payload.warnings.map((w) => warningText(w));
        setMessage(texts.join("\n"));
        // 编码/换行提示不能只留在状态栏：用原生对话框明确告知
        void message(texts.join("\n"), {
          title: tr("dialogs.openWarningsTitle"),
          kind: "warning",
        }).catch(() => undefined);
      } else {
        setMessage("");
      }
    } catch (err) {
      setMessage(tr("status.openFailed", { message: errorText(err) }));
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
  let lastSaveFailed = false;
  const writeWithFault = async (req: Parameters<typeof writeTextFile>[0]) => {
    if (testFault.delayMs > 0) await new Promise((r) => setTimeout(r, testFault.delayMs));
    if (testFault.failNext) {
      testFault.failNext = false;
      throw { kind: "io", code: "saveTestFailure", params: {} };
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
    lastSaveFailed = false;
    if (!t) return false;
    // 取文档内容前先同步回写表格防抖（⌘S 常发生在 350ms 防抖窗口内）
    if (t.id === activeId && editor) editor.flushPendingEdits();
    if (!(await acquireSave(t))) {
      setMessage(tr("status.autoSavingWait"));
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
          defaultPath: t.meta.path ?? tr("common.untitledMd"),
        });
        if (!target) return false;
        if (target !== t.meta.path) {
          if (tabs.some((x) => x.id !== t.id && x.meta.path === target)) {
            setMessage(tr("status.alreadyOpen", { name: basename(target) }));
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
        // 原地保存会覆盖原文件；另存到新目标只是写入目标文件，两种情况分开提示
        const lossyMessage = targetChanged
          ? tr("dialogs.lossyMessage", { name: basename(savePath) })
          : tr("dialogs.lossyMessageInPlace", { name: basename(savePath) });
        const ok = await confirm(lossyMessage, {
          title: tr("dialogs.lossyTitle"),
          kind: "warning",
          okLabel: tr("common.save"),
          cancelLabel: tr("common.cancel"),
        });
        if (!ok) {
          setMessage(tr("status.saveCanceledLossy"));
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
        const ok = await confirm(tr("dialogs.emptyMessage", { name: basename(savePath) }), {
          title: tr("dialogs.emptyTitle"),
          kind: "warning",
          okLabel: tr("common.save"),
          cancelLabel: tr("common.cancel"),
        });
        if (!ok) {
          setMessage(tr("status.saveCanceledEmpty"));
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
      setMessage(tr("status.saved", { bytes: formatNumber(res.bytesWritten) }));
      return true;
    } catch (err) {
      if (isAppError(err)) {
        const hint =
          err.kind === "conflict"
            ? tr("status.saveAbortedConflict")
            : err.kind === "unencodable"
              ? errorText(err)
              : tr("status.saveFailed", { message: errorText(err) });
        setMessage(hint);
        if (err.kind === "unencodable" && allowUtf8Offer && !override) {
          // 保存锁在 finally 里释放；下一拍再弹「另存为 UTF-8」
          window.setTimeout(() => void offerUtf8Save(t), 0);
        }
      } else {
        setMessage(tr("status.saveFailed", { message: errorText(err) }));
      }
      lastSaveFailed = true;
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
      ok = await confirm(tr("dialogs.utf8Message", { encoding: t.meta.encoding }), {
        title: tr("dialogs.utf8Title"),
        kind: "warning",
        okLabel: tr("dialogs.utf8Ok"),
        cancelLabel: tr("common.cancel"),
      });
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
      if (t.id === activeId) setMessage(tr("status.lossyPaused"));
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
        setMessage(tr("status.autosaved"));
      }
    } catch (err) {
      if (isAppError(err) && err.kind === "conflict") {
        t.meta.conflict = true;
        if (t.id === activeId) setMessage(tr("status.autosaveConflict"));
      } else if (isAppError(err) && err.kind === "emptyOverwrite") {
        // 空内容保护：自动保存绝不把非空文件截断；等用户手动保存时确认
        if (t.id === activeId) {
          setMessage(tr("status.autosaveSkippedEmpty", { save: formatShortcut("Ctrl+S") }));
        }
      } else {
        setMessage(
          tr("status.autosaveFailed", {
            name: t.meta.path ? basename(t.meta.path) : tr("common.untitled"),
            message: errorText(err),
          }),
        );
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
        setMessage(tr("status.readDirFailed", { message: errorText(err) }));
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
    // 文件排序按当前语言排序规则（Intl.Collator），目录在前
    const collator = new Intl.Collator(getLang());
    const ordered = [...entries].sort((a, b) =>
      a.isDir === b.isDir ? collator.compare(a.name, b.name) : a.isDir ? -1 : 1,
    );
    for (const e of ordered) {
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
      setMessage(tr("status.needSaveForImage", { shortcut: formatShortcut("Ctrl+S") }));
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
      setMessage(tr("status.imageSavedNotInserted", { path: text }));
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
        if (
          !insertImageLinkAtTarget(
            target,
            `![${tr("image.alt")}](${saved.relativePath})`,
          )
        ) {
          return;
        }
        setMessage(tr("status.imageInserted", { path: saved.relativePath }));
      } catch (err) {
        setMessage(tr("status.imageSaveFailed", { message: errorText(err) }));
      }
    })();
  };

  // ── 导出 ──
  const doExportHtml = async () => {
    const t = activeTab();
    if (!t) return;
    const target = await save({
      filters: [{ name: "HTML", extensions: ["html"] }],
      defaultPath: `${t.meta.path ? t.meta.path.replace(/\.[^.]+$/, "") : tr("common.untitled")}.html`,
    });
    if (!target) return;
    try {
      const n = await exportToHtmlFile(
        editor.getDoc(),
        t.meta.path ? basename(t.meta.path) : tr("common.untitled"),
        target,
      );
      setMessage(tr("status.exportHtmlDone", { bytes: formatNumber(n) }));
    } catch (err) {
      setMessage(tr("status.exportFailed", { message: errorText(err) }));
    }
  };

  const doExportPdf = async () => {
    const t = activeTab();
    if (!t) return;
    setMessage(tr("status.printPreparing"));
    try {
      await printToPdf(
        editor.getDoc(),
        t.meta.path ? basename(t.meta.path) : tr("common.untitled"),
        t.meta.path,
      );
      setMessage(tr("status.printPanelOpened"));
    } catch (err) {
      const msg = errorText(err);
      setMessage(tr("status.printFailed", { message: msg }));
      // 状态栏一行不够显眼：用原生对话框明确提示失败原因
      void message(tr("status.pdfExportFailed", { message: msg }), {
        title: tr("dialogs.pdfFailedTitle"),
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
            if (
              !insertImageLinkAtTarget(
                target,
                `![${tr("image.alt")}](${saved.relativePath})`,
              )
            ) {
              return;
            }
          } catch (err) {
            setMessage(tr("status.imageCopyFailed", { message: errorText(err) }));
          }
        }
      })();
    })
    .catch((err) => setMessage(tr("status.dropListenFailed", { message: errorText(err) })));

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
    recentSel.innerHTML = "";
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = tr("toolbar.recent");
    recentSel.appendChild(placeholder);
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
    setMessage(tr("status.newDoc", { save: formatShortcut("Ctrl+S") }));
  };

  const promptTableSize = (): Promise<{ cols: number; rows: number } | null> =>
    new Promise((resolve) => {
      const box = document.createElement("div");
      box.className = "modal";
      const h = document.createElement("h3");
      h.textContent = tr("dialogs.tableTitle");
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
      const colsInput = makeField(tr("dialogs.tableCols"), 2, 1, 10);
      const rowsInput = makeField(tr("dialogs.tableRows"), 2, 2, 30);
      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = tr("common.cancel");
      const ok = document.createElement("button");
      ok.type = "button";
      ok.textContent = tr("common.insert");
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
    const pos = cmd.insertBlockSnippet(
      editor.view,
      buildTableSnippet(size.cols, size.rows, (i) => tr(`table.col${i + 1}`)),
    );
    setMessage(
      tr("status.tableInserted", {
        rows: formatNumber(size.rows),
        cols: formatNumber(size.cols),
      }),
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
      filters: [
        {
          name: tr("image.filter"),
          extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"],
        },
      ],
    });
    if (typeof selected !== "string") return;
    try {
      const saved = await copyImageToAssets(target.path, selected);
      if (
        !insertImageLinkAtTarget(
          target,
          `![${tr("image.alt")}](${saved.relativePath})`,
        )
      ) {
        return;
      }
      setMessage(tr("status.imageInserted", { path: saved.relativePath }));
    } catch (err) {
      setMessage(tr("status.imageInsertFailed", { message: errorText(err) }));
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
        setMessage(tr("status.noSelection"));
        return;
      }
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        setMessage(tr("status.copyFailed"));
        return;
      }
      if (cut) {
        selection?.deleteFromDocument();
        // 触发单元格 input，让 setCell/markModified 同步到 rows
        cell.dispatchEvent(new Event("input", { bubbles: true }));
      }
      setMessage(cut ? tr("status.cut") : tr("status.copied"));
      return;
    }
    const view = editor.view;
    const sel = view.state.selection.main;
    if (sel.empty) {
      setMessage(tr("status.noSelection"));
      return;
    }
    const text = view.state.sliceDoc(sel.from, sel.to);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      setMessage(tr("status.copyFailed"));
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
    setMessage(cut ? tr("status.cut") : tr("status.copied"));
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
      setMessage(tr("status.pasteUnavailable", { shortcut: formatShortcut("Ctrl+V") }));
    }
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setMessage(tr("status.copyPathDone"));
    } catch {
      setMessage(tr("status.copyPathFailed"));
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
      cancel.textContent = tr("common.cancel");
      const ok = document.createElement("button");
      ok.type = "button";
      ok.textContent = tr("common.confirm");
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
    ok.textContent = tr("common.close");
    ok.className = "primary";
    actions.appendChild(ok);
    box.append(h, body, actions);
    const close = showModal(box);
    ok.addEventListener("click", close);
    ok.focus();
  };

  const shortcutsHtml = formatShortcut(`<table>
    <tr><td>${tr("shortcuts.newOpenSave")}</td><td>Ctrl+N / Ctrl+O / Ctrl+S / Ctrl+Shift+S</td></tr>
    <tr><td>${tr("shortcuts.closeTab")}</td><td>Ctrl+W</td></tr>
    <tr><td>${tr("shortcuts.findReplace")}</td><td>Ctrl+F / ${REPLACE_SHORTCUT}</td></tr>
    <tr><td>${tr("shortcuts.inlineFormat")}</td><td>Ctrl+B / Ctrl+I / Ctrl+Shift+X / ${INLINE_CODE_SHORTCUT}</td></tr>
    <tr><td>${tr("shortcuts.link")}</td><td>Ctrl+K</td></tr>
    <tr><td>${tr("shortcuts.headings")}</td><td>Ctrl+1…6 / Ctrl+0</td></tr>
    <tr><td>${tr("shortcuts.quote")}</td><td>${QUOTE_SHORTCUT}</td></tr>
    <tr><td>${tr("shortcuts.codeTable")}</td><td>Ctrl+Shift+K / Ctrl+Shift+T</td></tr>
    <tr><td>${tr("shortcuts.sourceMode")}</td><td>Ctrl+/</td></tr>
    <tr><td>${tr("shortcuts.undoRedo")}</td><td>Ctrl+Z / Ctrl+Shift+Z</td></tr>
  </table>`);

  const showShortcuts = () => showInfo(tr("shortcuts.title"), shortcutsHtml);

  const showAbout = async () => {
    let version = "0.1.3";
    try {
      version = await getVersion();
    } catch {
      /* 浏览器调试环境无 Tauri API 时用回退值 */
    }
    showInfo(
      tr("about.title"),
      `<p><strong>mdwell</strong> v${version}</p>
       <p>${tr("about.description")}</p>
       <p>${tr("about.data")}</p>`,
    );
  };

  const refreshTree = () => {
    if (!folderRoot) return;
    filetree.innerHTML = "";
    filetree.appendChild(buildDirNode(folderRoot, 0));
  };

  const doNewFileIn = async (dir: string) => {
    const name = await promptText(
      tr("dialogs.newFileTitle"),
      tr("common.untitledMd"),
      tr("dialogs.newFilePlaceholder"),
    );
    if (name === null) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    if (/[\\/:*?"<>|]/.test(trimmed)) {
      setMessage(tr("status.invalidFileName"));
      return;
    }
    const fileName = /\.(md|markdown|txt)$/i.test(trimmed) ? trimmed : `${trimmed}.md`;
    const full = joinPath(dir, fileName, detectSep(dir));
    try {
      if (await pathExists(full)) {
        setMessage(tr("status.newFileExists", { name: fileName }));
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
      setMessage(tr("status.newFileCreated", { name: fileName }));
      refreshTree();
    } catch (err) {
      setMessage(tr("status.newFileFailed", { message: errorText(err) }));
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
        const name = t.meta.path ? basename(t.meta.path) : tr("common.untitled");
        if (t.meta.dirty) {
          // 弹窗前暂停自动保存，取消关闭时再恢复
          if (t.saveTimer !== undefined) {
            window.clearTimeout(t.saveTimer);
            t.saveTimer = undefined;
          }
          let ok = false;
          closingTabs.add(t.id);
          try {
            ok = await confirm(tr("dialogs.closeOtherMessage", { name }), {
              title: tr("dialogs.closeOtherTitle"),
              kind: "warning",
              okLabel: tr("common.close"),
              cancelLabel: tr("common.cancel"),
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
      h.textContent = tr("dialogs.exitTitle");
      const p = document.createElement("p");
      p.className = "modal-body";
      p.textContent = tr("dialogs.exitMessage", { name });
      const actions = document.createElement("div");
      actions.className = "modal-actions exit-actions";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = tr("common.cancel");
      const discard = document.createElement("button");
      discard.type = "button";
      discard.textContent = tr("common.dontSave");
      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.textContent = tr("common.save");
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
        const name = t.meta.path ? basename(t.meta.path) : tr("common.untitled");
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
          if (!lastSaveFailed) {
            setMessage(tr("status.exitCanceled"));
          }
          return;
        }
      }
      // 最终核对：flush 后按标签（ID/dirty，editEpoch 变化会置 dirty）再查一遍，
      // 防止确认期间出现漏网的新修改（新建/切换/编辑已被禁止，这里是兜底）
      if (editor) editor.flushPendingEdits();
      const leftover = tabs.filter((t) => t.meta.dirty && !discarded.has(t.id));
      if (leftover.length > 0) {
        setMessage(tr("status.exitCanceled"));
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

  const buildMenus = (): MenuDef[] => [
    {
      label: tr("menu.file"),
      items: [
        { label: tr("menu.new"), shortcut: "Ctrl+N", run: doNewDoc },
        { label: tr("menu.open"), shortcut: "Ctrl+O", run: doOpen },
        { label: tr("menu.openFolder"), run: doOpenFolder },
        "sep",
        { label: tr("menu.save"), shortcut: "Ctrl+S", run: () => doSave(false) },
        { label: tr("menu.saveAs"), shortcut: "Ctrl+Shift+S", run: () => doSave(true) },
        "sep",
        { label: tr("menu.exportHtml"), run: doExportHtml },
        { label: tr("menu.exportPdf"), run: doExportPdf },
        "sep",
        {
          label: tr("menu.closeTab"),
          shortcut: "Ctrl+W",
          run: () => {
            const t = activeTab();
            if (t) void closeTab(t.id);
          },
        },
        {
          label: tr("menu.quit"),
          run: requestExit,
        },
      ],
    },
    {
      label: tr("menu.edit"),
      items: [
        { label: tr("menu.undo"), shortcut: "Ctrl+Z", run: () => void cmd.undo(editor.view) },
        { label: tr("menu.redo"), shortcut: "Ctrl+Shift+Z", run: () => void cmd.redo(editor.view) },
        "sep",
        { label: tr("menu.cut"), shortcut: "Ctrl+X", run: () => void copyOrCut(true) },
        { label: tr("menu.copy"), shortcut: "Ctrl+C", run: () => void copyOrCut(false) },
        { label: tr("menu.paste"), shortcut: "Ctrl+V", run: pasteFromClipboard },
        "sep",
        { label: tr("menu.find"), shortcut: "Ctrl+F", run: () => cmd.openFind(editor.view) },
        { label: tr("menu.replace"), shortcut: REPLACE_SHORTCUT, run: () => cmd.openFind(editor.view) },
        "sep",
        { label: tr("menu.selectAll"), shortcut: "Ctrl+A", run: () => void cmd.selectAll(editor.view) },
      ],
    },
    {
      label: tr("menu.paragraph"),
      items: [
        ...[1, 2, 3, 4, 5, 6].map((n) => ({
          label: tr("menu.heading", { n }),
          shortcut: `Ctrl+${n}`,
          run: () => cmd.setHeading(editor.view, n),
        })),
        { label: tr("menu.body"), shortcut: "Ctrl+0", run: () => cmd.setHeading(editor.view, 0) },
        "sep",
        { label: tr("menu.quote"), shortcut: QUOTE_SHORTCUT, run: () => cmd.toggleQuote(editor.view) },
        { label: tr("menu.bulletList"), run: () => cmd.toggleList(editor.view, "-") },
        { label: tr("menu.orderedList"), run: () => cmd.toggleList(editor.view, "1.") },
        { label: tr("menu.taskList"), run: () => cmd.toggleList(editor.view, "- [ ]") },
        "sep",
        { label: tr("menu.codeBlock"), shortcut: "Ctrl+Shift+K", run: () => cmd.insertCodeBlock(editor.view) },
        { label: tr("menu.table"), shortcut: "Ctrl+Shift+T", run: doInsertTable },
        { label: tr("menu.mathBlock"), run: () => cmd.insertMathBlock(editor.view) },
        { label: tr("menu.hr"), run: () => cmd.insertHr(editor.view) },
      ],
    },
    {
      label: tr("menu.format"),
      items: [
        { label: tr("menu.bold"), shortcut: "Ctrl+B", run: () => cmd.wrapSelection(editor.view, "**", "**") },
        { label: tr("menu.italic"), shortcut: "Ctrl+I", run: () => cmd.wrapSelection(editor.view, "*", "*") },
        { label: tr("menu.strikethrough"), shortcut: "Ctrl+Shift+X", run: () => cmd.wrapSelection(editor.view, "~~", "~~") },
        { label: tr("menu.inlineCode"), shortcut: INLINE_CODE_SHORTCUT, run: () => cmd.wrapSelection(editor.view, "`", "`") },
        "sep",
        { label: tr("menu.link"), shortcut: "Ctrl+K", run: () => cmd.insertLink(editor.view) },
        { label: tr("menu.image"), run: doInsertImage },
      ],
    },
    {
      label: tr("menu.view"),
      items: [
        {
          label: tr("menu.sourceMode"),
          shortcut: "Ctrl+/",
          checked: () => editor.isSourceMode(),
          run: () => {
            editor.toggleSourceMode();
          },
        },
        "sep",
        { label: tr("menu.focusMode"), checked: () => focusCb.checked, run: toggleFocus },
        { label: tr("menu.typewriterMode"), checked: () => twCb.checked, run: toggleTypewriter },
        "sep",
        { label: tr("menu.toggleSidebar"), checked: () => sidebarVisible, run: toggleSidebar },
        "sep",
        { label: tr("menu.language"), run: (_anchor, rect) => openLanguageMenu(rect) },
      ],
    },
    {
      label: tr("menu.help"),
      items: [
        { label: tr("menu.shortcuts"), run: showShortcuts },
        { label: tr("menu.about"), run: showAbout },
      ],
    },
  ];
  const menubarEl = root.querySelector<HTMLElement>("#menubar")!;
  const refreshMenus = () => createMenuBar(menubarEl, buildMenus());
  refreshMenus();

  const switchLanguage = (lang: Lang): void => {
    setLang(lang);
  };

  const openLanguageMenu = (rect?: DOMRect): void => {
    showContextMenu(
      rect ? rect.right - 8 : Math.round(window.innerWidth / 2),
      rect ? rect.top : 80,
      SUPPORTED_LANGS.map((id) => ({
        label: tr(LANG_META[id].nativeKey),
        checked: getLang() === id,
        run: () => switchLanguage(id),
      })),
    );
  };

  const refreshStaticLabels = (): void => {
    undoBtn.textContent = tr("toolbar.undo");
    undoBtn.title = formatShortcut("Ctrl+Z");
    redoBtn.textContent = tr("toolbar.redo");
    redoBtn.title = formatShortcut("Ctrl+Shift+Z");
    const setLabel = (selector: string, text: string) => {
      const el = root.querySelector<HTMLElement>(selector);
      if (el) el.textContent = text;
    };
    const setTitle = (selector: string, title: string) => {
      const el = root.querySelector<HTMLElement>(selector);
      if (el) el.title = title;
    };
    setLabel("#btn-open", tr("toolbar.open"));
    setTitle("#btn-open", formatShortcut("Ctrl+O"));
    setLabel("#btn-save", tr("toolbar.save"));
    setTitle("#btn-save", formatShortcut("Ctrl+S"));
    setLabel("#btn-save-as", tr("toolbar.saveAs"));
    setTitle("#btn-save-as", formatShortcut("Ctrl+Shift+S"));
    setLabel("#btn-open-folder", tr("toolbar.openFolder"));
    setLabel("#btn-export-html", tr("toolbar.exportHtml"));
    setLabel("#btn-export-pdf", tr("toolbar.exportPdf"));
    setLabel("#lbl-focus", tr("toolbar.focus"));
    setLabel("#lbl-typewriter", tr("toolbar.typewriter"));
    setLabel("#sidebar-files", tr("sidebar.files"));
    setLabel("#sidebar-outline", tr("sidebar.outline"));
    if (!folderRoot) setLabel("#filetree", tr("sidebar.noFolder"));
    recentSel.title = tr("toolbar.recent");
    refreshRecent();
    if (folderRoot) refreshTree();
    if (activeTab()) refreshChrome();
    // 表格 widget 的 title/菜单文案在 DOM 里，重建一次预览装饰让它们换语言
    if (editor && activeTab()) editor.setDocPath(activeTab()?.meta.path ?? null);
  };

  onLangChange(() => {
    refreshStaticLabels();
    refreshMenus();
    refreshChrome();
    renderTabs();
    if (editor && activeTab()) updateOutline(editor.getModel());
    void invoke("set_language", { lang: getLang() }).catch(() => undefined);
  });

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
      { label: tr("menu.undo"), shortcut: "Ctrl+Z", run: () => void cmd.undo(editor.view) },
      { label: tr("menu.redo"), shortcut: "Ctrl+Shift+Z", run: () => void cmd.redo(editor.view) },
      "sep",
      { label: tr("menu.cut"), shortcut: "Ctrl+X", run: () => void copyOrCut(true) },
      { label: tr("menu.copy"), shortcut: "Ctrl+C", run: () => void copyOrCut(false) },
      { label: tr("menu.paste"), shortcut: "Ctrl+V", run: pasteFromClipboard },
      "sep",
      { label: tr("context.insertTable"), shortcut: "Ctrl+Shift+T", run: doInsertTable },
      { label: tr("context.insertImage"), run: doInsertImage },
      { label: tr("context.insertLink"), shortcut: "Ctrl+K", run: () => cmd.insertLink(editor.view) },
      "sep",
      { label: tr("menu.bold"), shortcut: "Ctrl+B", run: () => cmd.wrapSelection(editor.view, "**", "**") },
      { label: tr("menu.italic"), shortcut: "Ctrl+I", run: () => cmd.wrapSelection(editor.view, "*", "*") },
      { label: tr("menu.strikethrough"), shortcut: "Ctrl+Shift+X", run: () => cmd.wrapSelection(editor.view, "~~", "~~") },
      { label: tr("menu.inlineCode"), shortcut: INLINE_CODE_SHORTCUT, run: () => cmd.wrapSelection(editor.view, "`", "`") },
      "sep",
      { label: tr("context.heading1"), shortcut: "Ctrl+1", run: () => cmd.setHeading(editor.view, 1) },
      { label: tr("menu.body"), shortcut: "Ctrl+0", run: () => cmd.setHeading(editor.view, 0) },
      { label: tr("menu.quote"), run: () => cmd.toggleQuote(editor.view) },
      { label: tr("menu.bulletList"), run: () => cmd.toggleList(editor.view, "-") },
      { label: tr("menu.orderedList"), run: () => cmd.toggleList(editor.view, "1.") },
      { label: tr("menu.codeBlock"), run: () => cmd.insertCodeBlock(editor.view) },
      "sep",
      {
        label: tr("menu.sourceMode"),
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
      { label: tr("context.tabClose"), shortcut: "Ctrl+W", run: () => closeTab(id) },
      { label: tr("context.closeOthers"), run: () => closeOtherTabs(id) },
      {
        label: tr("context.copyFilePath"),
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
        { label: tr("context.open"), run: () => void openPath(p) },
        { label: tr("context.copyPath"), run: () => void copyText(p) },
      ]);
      return;
    }
    const dir = dirWrap?.querySelector("summary")?.title || folderRoot || "";
    showContextMenu(e.clientX, e.clientY, [
      { label: tr("context.newMdFile"), run: () => void doNewFileIn(dir) },
      { label: tr("context.refresh"), run: refreshTree },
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
  setMessage(
    tr("status.ready", {
      open: formatShortcut("Ctrl+O"),
      save: formatShortcut("Ctrl+S"),
      source: formatShortcut("Ctrl+/"),
    }),
  );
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
        editor.insertAtCursor(`![${tr("image.alt")}](${saved.relativePath})`);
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
        return buildExportHtml(editor.getDoc(), tr("common.preview"));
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
          t?.meta.path ? basename(t.meta.path) : tr("common.untitled"),
          path,
        );
      },
    };
  }
}
