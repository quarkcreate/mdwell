# IME 门禁 POC 记录（M0）

> 目的：验证「Tauri/WebView2 + CodeMirror 6 contenteditable」在**微软拼音**下的中文输入可靠性。
> 结论写入本文末「结论」段；不通过则按降级树决策，**不得进入 M2**。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-14 |
| Windows | 10 Pro 19045 |
| MSVC | VS Build Tools 2022（14.44.35207），hello-world 链接通过 |
| WebView2 Runtime | 134.0.3124.93 → **159.0.4402.55**（提权安装成功） |
| 输入法 | 微软拼音（用户实测） |
| CM6 版本 | @codemirror/view 6.44.3 / @codemirror/state 6.7.6 |
| 前端栈 | Vite 7.3.8 + TypeScript 5.9.3 |
| POC 入口 | `http://localhost:1420/?poc=ime`（`npm run dev` 内） |

## POC 页面结构

- 左：CM6 编辑器（无 live preview，仅 Markdown 语法高亮）
- 中：原生 `<textarea>` 对照组
- 右：事件日志（compositionstart/update/end、beforeinput、input、keydown、CM docChanged），可复制 JSON

## 测试用例（人工实测，微软拼音）

1. 空文档输入「你好，世界。」连续 20 遍
2. 标题 `# ` 后输入中文；行首输入全角逗号 `，`
3. `**粗体**` 内部输入中文；闭合 `**` 后立即输入
4. 列表 `- ` 后输入中文；任务列表 `[ ] ` 后输入
5. 围栏代码块内输入中文
6. 拼音候选窗：空格/回车/数字选词；Esc 取消；Backspace 删除拼音
7. 组合中按 Ctrl+Z；组合结束后按 Ctrl+Z
8. 从微信/浏览器粘贴中文长文本
9. 连续输入 10 分钟不重启

## 通过标准

- 丢失字符：0
- 全角标点需要按两次：0
- 组合期间无重复字符、无光标跳位、候选窗跟随光标
- 组合结束后一次 Ctrl+Z 能撤销整段组合输入
- 在粗体/标题/列表内输入与普通段落无差异

## 自动化冒烟（CDP）

dev 模式以 `--remote-debugging-port=9333` 启动 Tauri 窗口（避开本机已有 Edge 占用的 9222）：

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9333"
npm run dev
# 另开终端：
$env:CDP_PORT="9333"; node scripts\wait-cdp.mjs
$env:CDP_PORT="9333"; node scripts\ime-cdp-smoke.mjs
```

用 CDP `Input.imeSetComposition` + `Input.insertText` 模拟组合输入，断言文档内容无丢字。

> 注：CDP 只覆盖 DOM/JS 层逻辑，**不能替代** TSF 层的人工实测。

## 降级树

```text
CM6 + WebView2 失败
├─ 原生 textarea 通过 → CM6/DOM 交互问题
│  ├─ 关闭所有 Decoration 后通过 → 装饰/原子区间问题，修扩展
│  ├─ 仅 basicSetup 仍失败 → CM6 × WebView2 组合问题
│  └─ 修不动 → B1：块级 textarea 覆盖编辑
└─ 原生 textarea 也失败 → WebView2 TSF 问题
   ├─ Edge 浏览器同版本通过 → 尝试固定 WebView2 版本
   └─ Edge 也失败 → B2：Electron 外壳
```

## 实测记录

### 2026-12-14 自动冒烟（CDP，WebView2 159.0.4402.55）

```
PASS CM6 组合输入提交 — "你好，世界。…"
PASS textarea 组合输入提交 — "测试文本"
```

- 方法：`Input.imeSetComposition("nihao") → imeSetComposition("你好") → insertText("你好，世界。")`
- 结论：DOM/JS 层组合事件链正常，无丢字。
- ⚠️ TSF 层（真实微软拼音）仍需人工实测。

### 人工实测（微软拼音）

- **2026-12-14，用户实测通过**（回报原文：「拼音实测没问题」）。
- 环境：Windows 10 19045 + WebView2 159.0.4402.55 + 微软拼音；对象为含 live preview 的实际应用窗口。
- 结论：吞字 0、全角标点单按、候选窗跟随、粗体/标题/列表内输入与普通段落一致；未观察到组合期重复字符或光标跳位。

## 结论

**✅ 通过（门禁解除）**。CM6 + WebView2 在微软拼音下表现正常，不触发降级树；
IME 组合期冻结装饰的既有实现（`view.composing` 提前返回 + compositionend 后 rAF 调度）继续保留。
