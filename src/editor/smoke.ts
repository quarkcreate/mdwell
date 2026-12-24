import { EditorView, keymap, drawSelection, dropCursor } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { parseMarkdown } from "../wasm/loader";
import type { DocModel } from "../wasm/types";

const DEMO = `# mdwell 冒烟页

这是一个最小冒烟编辑器：CM6 + Markdown 语法高亮 + Rust/WASM 解析。

- 中文输入：你好，世界！
- 列表项二

> 如果看到这段文字并可正常编辑输入，说明 WebView2 + CM6 基本可用。
`;

export function createSmokeEditor(root: HTMLElement): EditorView {
  root.innerHTML = `
    <div class="smoke-bar">
      <a href="/?poc=ime">打开 IME 门禁 POC →</a>
      <span id="smoke-status" class="smoke-status">WASM 加载中…</span>
    </div>
    <div class="smoke-host"></div>`;

  const host = root.querySelector<HTMLDivElement>(".smoke-host")!;
  const status = root.querySelector<HTMLSpanElement>("#smoke-status")!;

  let revision = 0;
  let timer: number | undefined;

  const updateStatus = (model: DocModel) => {
    const s = model.stats;
    status.textContent = `${s.words} 字 · ${s.chars} 字符 · ${s.paragraphs} 段 · ${model.outline.length} 个标题`;
  };

  const scheduleParse = (view: EditorView) => {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = window.setTimeout(async () => {
      const model = await parseMarkdown(view.state.doc.toString(), ++revision);
      updateStatus(model);
    }, 200);
  };

  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: DEMO,
      extensions: [
        history(),
        drawSelection(),
        dropCursor(),
        EditorView.lineWrapping,
        markdown(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) scheduleParse(u.view);
        }),
      ],
    }),
  });

  scheduleParse(view);
  return view;
}
