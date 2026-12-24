import { EditorView, keymap, drawSelection, dropCursor, lineNumbers, highlightActiveLine } from "@codemirror/view";
import { EditorState, Compartment } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { search, searchKeymap } from "@codemirror/search";
import {
  livePreviewExtension,
  PreviewScheduler,
  refreshPreview,
  docModelField,
  blockDecoField,
  flushPendingTableEdit,
  flushPendingTableEditSoft,
  setTablePreviewResume,
  clearTableInsertContext,
} from "./livePreview";
import {
  insertCodeBlock,
  insertLink,
  setHeading,
  toggleQuote,
  wrapSelection,
} from "./commands";
import type { DocModel } from "../wasm/types";
import { INLINE_CODE_KEY, QUOTE_KEY } from "../shortcuts";
import { listMarkerEnd } from "./listMarker";
import { shouldSnapToLineEnd } from "./lineEndClick";
import { shouldClearTableAnchor } from "./tableOps";
import { UI_FONT_STACK } from "../fonts";

export interface MainEditor {
  view: EditorView;
  setDoc(text: string, docPath?: string | null): void;
  setDark(dark: boolean): void;
  getDoc(): string;
  flushPendingEdits(force?: boolean): void;
  toggleSourceMode(): boolean;
  isSourceMode(): boolean;
  setDocPath(path: string | null): void;
  setEditable(on: boolean): void;
  parseNow(): void;
  getModel(): DocModel;
  blockDecoCount(): number;
  scrollTo(pos: number): void;
  onModel(cb: (m: DocModel) => void): void;
  gotoPos(pos: number): void;
  insertText(text: string): void;
  insertAtCursor(text: string): void;
  setTypewriter(on: boolean): void;
  createState(doc: string, docPath: string | null): EditorState;
  getState(): EditorState;
  setState(state: EditorState, docPath: string | null): void;
}

function baseTheme(dark: boolean) {
  return EditorView.theme(
    {
      "&": { height: "100%", fontSize: "15px" },
      ".cm-scroller": {
        fontFamily: UI_FONT_STACK,
        lineHeight: "1.7",
      },
      ".cm-content": { padding: "16px 32px", maxWidth: "860px", margin: "0 auto" },
    },
    { dark },
  );
}

export function createMainEditor(
  host: HTMLElement,
  onChange: (doc: string) => void,
  dark: boolean,
): MainEditor {
  const docPathRef: { current: string | null } = { current: null };
  const previewCompartment = new Compartment();
  const themeCompartment = new Compartment();
  const editableCompartment = new Compartment();
  const sourceMode = { value: false };
  const modelListeners: ((m: DocModel) => void)[] = [];
  let typewriter = false;
  let scheduler: PreviewScheduler | null = null;

  const previewExt = () =>
    livePreviewExtension({ getDocPath: () => docPathRef.current });

  const extensions = () => [
    lineNumbers(),
    highlightActiveLine(),
    // 逐字回退：不让 500ms 内的连续输入合并成一步（IME 组合仍会合并为一步）
    history({ newGroupDelay: 0 }),
    drawSelection(),
    dropCursor(),
    EditorView.lineWrapping,
    markdown(),
    search({ top: true }),
    keymap.of([
      {
        key: "Mod-b",
        run: (v) => {
          wrapSelection(v, "**", "**");
          return true;
        },
      },
      {
        key: "Mod-i",
        run: (v) => {
          wrapSelection(v, "*", "*");
          return true;
        },
      },
      {
        key: "Mod-Shift-x",
        run: (v) => {
          wrapSelection(v, "~~", "~~");
          return true;
        },
      },
      {
        key: INLINE_CODE_KEY,
        run: (v) => {
          wrapSelection(v, "`", "`");
          return true;
        },
      },
      {
        key: "Mod-k",
        run: (v) => {
          insertLink(v);
          return true;
        },
      },
      ...[1, 2, 3, 4, 5, 6].map((n) => ({
        key: `Mod-${n}`,
        run: (v: EditorView) => {
          setHeading(v, n);
          return true;
        },
      })),
      {
        key: "Mod-0",
        run: (v) => {
          setHeading(v, 0);
          return true;
        },
      },
      {
        key: "Mod-Shift-k",
        run: (v) => {
          insertCodeBlock(v);
          return true;
        },
      },
      // ⌘⇧T 由 app.ts 的 keydown 统一处理（需要先弹行列数对话框）
      {
        key: QUOTE_KEY,
        run: (v) => {
          toggleQuote(v);
          return true;
        },
      },
      ...defaultKeymap,
      ...historyKeymap,
      ...searchKeymap,
      {
        key: "Mod-/",
        run: (v) => {
          toggleSourceMode(v);
          return true;
        },
      },
    ]),
    EditorView.contentAttributes.of({ spellcheck: "false" }),
    EditorView.domEventHandlers({
      // 点到表格外正文：下一次块级插入不再锚在之前的表格末尾
      mousedown(event) {
        const target = event.target as HTMLElement | null;
        if (target && !target.closest(".cm-md-table-edit")) clearTableInsertContext();
        return false;
      },
      // 点击列表标记/空列表项时，把光标放到标记之后，否则输入会变成「文字-」。
      click(event, v) {
        if (event.button !== 0) return false;
        const target = event.target as HTMLElement | null;
        // 任务框由 TaskWidget 自己处理，表格单元不介入
        if (target?.closest?.("input.cm-md-task, .cm-md-table-edit")) return false;
        const sel = v.state.selection.main;
        if (!sel.empty) return false;
        // 兜底：点击落在某行右侧空白（x 超过该行最后一个字符右边缘），
        // 但 CM 把光标放到了另一行（行高测量偏差时会这样）→ 收回到被点击行行尾。
        const clickedEl = target?.closest?.(".cm-line") as HTMLElement | null;
        if (clickedEl && v.state.doc.length > 0) {
          try {
            const clicked = v.state.doc.lineAt(v.posAtDOM(clickedEl));
            const endRight = v.coordsAtPos(clicked.to)?.right ?? null;
            if (
              shouldSnapToLineEnd(
                sel.empty,
                v.state.doc.lineAt(sel.head).number,
                clicked.number,
                event.clientX,
                endRight,
              )
            ) {
              v.dispatch({ selection: { anchor: clicked.to } });
              return true;
            }
          } catch {
            /* 坐标不可用时忽略 */
          }
        }
        const line = v.state.doc.lineAt(sel.head);
        const end = listMarkerEnd(line.text);
        if (end == null) return false;
        // 只在真正的列表块里调整，避免代码块等以 "- " 开头的行被误伤
        const model = v.state.field(docModelField, false);
        const inList = model?.blocks.some(
          (b) => b.kind === "listItem" && line.from >= b.from && line.from < b.to,
        );
        if (!inList) return false;
        const markerEnd = line.from + end;
        if (sel.head >= markerEnd) return false;
        v.dispatch({ selection: { anchor: markerEnd } });
        return true;
      },
    }),
    themeCompartment.of(baseTheme(dark)),
    // 退出确认期间禁止编辑（由 app.ts 切换）
    editableCompartment.of(EditorView.editable.of(true)),
    previewCompartment.of(previewExt()),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) {
        onChange(u.state.doc.toString());
        scheduler?.schedule();
      }
      // 键盘把选区移出表格后，不再把块级插入锚在旧表末尾
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        shouldClearTableAnchor(u.selectionSet, !!activeEl?.closest?.(".cm-md-table-edit"))
      ) {
        clearTableInsertContext();
      }
      if (typewriter && u.selectionSet) {
        requestAnimationFrame(() => {
          view.dispatch({
            effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: "center" }),
          });
        });
      }
      const model = u.state.field(docModelField);
      if (model !== u.startState.field(docModelField) && model.revision > 0) {
        for (const cb of modelListeners) cb(model);
      }
    }),
  ];

  const view = new EditorView({
    parent: host,
    state: EditorState.create({ doc: "", extensions: extensions() }),
  });
  scheduler = new PreviewScheduler(view);
  // 表格回写结束后恢复预览解析（避免只在 commit 时被推迟后就再也不解析）
  setTablePreviewResume(() => scheduler?.schedule());

  function toggleSourceMode(v: EditorView = view): boolean {
    // 切换前先回写表格防抖：预览扩展会卸载表格 DOM，否则未提交的修改会丢
    flushPendingTableEdit();
    sourceMode.value = !sourceMode.value;
    v.dispatch({
      effects: [
        previewCompartment.reconfigure(sourceMode.value ? [] : previewExt()),
        refreshPreview.of(null),
      ],
    });
    return sourceMode.value;
  }

  return {
    view,
    setDoc(text: string, docPath: string | null = null) {
      docPathRef.current = docPath;
      view.setState(EditorState.create({ doc: text, extensions: extensions() }));
      view.scrollDOM.scrollTop = 0;
      scheduler?.force();
      view.focus();
    },
    setDark(next: boolean) {
      view.dispatch({ effects: themeCompartment.reconfigure(baseTheme(next)) });
    },
    getDoc() {
      return view.state.doc.toString();
    },
    flushPendingEdits(force = true) {
      // 手动保存/切标签/退出用 force=true（IME 组合中也落盘）；
      // 自动保存用 force=false，组合输入期间不打断 IME。
      if (force) flushPendingTableEdit();
      else flushPendingTableEditSoft();
    },
    toggleSourceMode() {
      return toggleSourceMode();
    },
    isSourceMode() {
      return sourceMode.value;
    },
    setDocPath(path: string | null) {
      docPathRef.current = path;
      view.dispatch({ effects: refreshPreview.of(null) });
    },
    setEditable(on: boolean) {
      view.dispatch({
        effects: editableCompartment.reconfigure(EditorView.editable.of(on)),
      });
    },
    parseNow() {
      scheduler?.force();
    },
    getModel() {
      return view.state.field(docModelField);
    },
    blockDecoCount() {
      return view.state.field(blockDecoField, false)?.size ?? -1;
    },
    scrollTo(pos: number) {
      view.dispatch({ effects: EditorView.scrollIntoView(Math.min(pos, view.state.doc.length), { y: "center" }) });
    },
    onModel(cb: (m: DocModel) => void) {
      modelListeners.push(cb);
    },
    gotoPos(pos: number) {
      const p = Math.min(pos, view.state.doc.length);
      view.dispatch({
        selection: { anchor: p },
        effects: EditorView.scrollIntoView(p, { y: "start" }),
      });
      view.focus();
    },
    insertText(text: string) {
      // 测试钩子：在文末插入（模拟用户输入，不经过 DOM 事件）
      const len = view.state.doc.length;
      view.dispatch({ changes: { from: len, insert: text }, selection: { anchor: len + text.length } });
    },
    insertAtCursor(text: string) {
      const head = view.state.selection.main.head;
      view.dispatch({ changes: { from: head, insert: text }, selection: { anchor: head + text.length } });
      view.focus();
    },
    setTypewriter(on: boolean) {
      typewriter = on;
    },
    createState(doc: string, docPath: string | null) {
      docPathRef.current = docPath;
      return EditorState.create({ doc, extensions: extensions() });
    },
    getState() {
      return view.state;
    },
    setState(state: EditorState, docPath: string | null) {
      docPathRef.current = docPath;
      view.setState(state);
      scheduler?.force();
      view.focus();
    },
  };
}
