import { EditorView, keymap, drawSelection, dropCursor } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { search, searchKeymap } from "@codemirror/search";

type LogSource = "cm" | "ta" | "sys";

interface LogEntry {
  t: number;
  src: LogSource;
  type: string;
  detail?: string;
}

const POC_DOC = [
  "# 中文输入测试",
  "",
  "在这里输入：你好，世界。",
  "",
  "- 列表里输入：测试",
  "",
  "**粗体里输入：粗体**",
  "",
  "```js",
  "// 代码块里输入",
  "```",
  "",
].join("\n");

export function renderImePoc(root: HTMLElement): void {
  root.innerHTML = `
  <div class="poc">
    <header class="poc-header">
      <h1>IME 门禁 POC</h1>
      <div id="poc-meta" class="poc-meta"></div>
    </header>
    <main class="poc-grid">
      <section class="poc-pane">
        <h2>CodeMirror 6</h2>
        <p class="hint">在下方输入中文（行首、粗体内、列表内、代码块内都试）</p>
        <div id="poc-cm"></div>
      </section>
      <section class="poc-pane">
        <h2>原生 textarea（对照组）</h2>
        <p class="hint">同一输入法对照：textarea 正常 = WebView2 输入链本身正常</p>
        <textarea id="poc-ta" spellcheck="false" placeholder="在这里输入同样的中文……"></textarea>
      </section>
      <section class="poc-pane poc-log-pane">
        <h2>事件日志</h2>
        <div class="poc-actions">
          <button id="poc-clear" type="button">清空</button>
          <button id="poc-copy" type="button">复制日志 JSON</button>
          <label><input type="checkbox" id="poc-autoscroll" checked /> 自动滚动</label>
        </div>
        <ol id="poc-log" class="poc-log"></ol>
      </section>
    </main>
  </div>`;

  const meta = root.querySelector<HTMLDivElement>("#poc-meta")!;
  meta.textContent = [
    `UA: ${navigator.userAgent}`,
    `屏幕: ${screen.width}x${screen.height} @${devicePixelRatio}x`,
    `时间: ${new Date().toLocaleString()}`,
  ].join("  |  ");

  const logEl = root.querySelector<HTMLOListElement>("#poc-log")!;
  const autoscroll = root.querySelector<HTMLInputElement>("#poc-autoscroll")!;
  const entries: LogEntry[] = [];
  const MAX = 800;

  function log(src: LogSource, type: string, detail?: string): void {
    const e: LogEntry = { t: Math.round(performance.now()), src, type, detail };
    entries.push(e);
    if (entries.length > MAX) entries.shift();

    const li = document.createElement("li");
    li.className = `log-${src}`;
    li.textContent = `[${e.t}ms][${src}] ${type}${detail ? " " + detail : ""}`;
    logEl.appendChild(li);
    while (logEl.children.length > MAX) logEl.removeChild(logEl.firstElementChild!);
    if (autoscroll.checked) logEl.scrollTop = logEl.scrollHeight;
  }

  root.querySelector<HTMLButtonElement>("#poc-clear")!.onclick = () => {
    entries.length = 0;
    logEl.innerHTML = "";
  };
  root.querySelector<HTMLButtonElement>("#poc-copy")!.onclick = async () => {
    const json = JSON.stringify(entries, null, 2);
    try {
      await navigator.clipboard.writeText(json);
      log("sys", "日志已复制到剪贴板", `${entries.length} 条`);
    } catch (err) {
      console.error(json);
      log("sys", "复制失败，已打印到控制台", String(err));
    }
  };

  // ── CM6 测试区 ──
  const cmHost = root.querySelector<HTMLDivElement>("#poc-cm")!;
  const view = new EditorView({
    parent: cmHost,
    state: EditorState.create({
      doc: POC_DOC,
      extensions: [
        history(),
        drawSelection(),
        dropCursor(),
        EditorView.lineWrapping,
        markdown(),
        search({ top: true }),
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            let added = "";
            u.changes.iterChanges((_fromA, _toA, _fromB, _toB, ins) => {
              added += ins.toString();
            });
            log(
              "cm",
              "docChanged",
              `ins=${JSON.stringify(added).slice(0, 80)} len=${u.state.doc.length}`,
            );
          }
          if (u.focusChanged) log("cm", u.view.hasFocus ? "focus" : "blur");
        }),
      ],
    }),
  });

  const attachInputLog = (el: HTMLElement, src: LogSource): void => {
    const types = [
      "compositionstart",
      "compositionupdate",
      "compositionend",
      "beforeinput",
      "input",
      "keydown",
    ] as const;

    for (const t of types) {
      el.addEventListener(
        t,
        (ev) => {
          let detail = "";
          if (t === "beforeinput" || t === "input") {
            const ie = ev as InputEvent;
            detail = `data=${JSON.stringify(ie.data)} inputType=${ie.inputType} composing=${ie.isComposing}`;
          } else if (t === "compositionupdate") {
            detail = `data=${JSON.stringify((ev as CompositionEvent).data)}`;
          } else if (t === "keydown") {
            const ke = ev as KeyboardEvent;
            detail = ke.key === "Process" ? "key=Process (IME)" : `key=${ke.key} code=${ke.code}`;
          }
          log(src, t, detail);
        },
        true,
      );
    }
  };

  attachInputLog(view.contentDOM, "cm");

  const ta = root.querySelector<HTMLTextAreaElement>("#poc-ta")!;
  attachInputLog(ta, "ta");
  ta.addEventListener("input", () => log("ta", "len", String(ta.value.length)));

  log("sys", "POC 就绪", "CM6 与 textarea 事件监听已挂载");
}
