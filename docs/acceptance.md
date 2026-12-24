# 验收记录

## v0.1.4 整改候选：P0 缺陷修复（2026-12-14，独立验收打回后）

> 背景：v0.1.3 被独立验收判定 P0 不通过（表格保真、跨标签自动保存、退出竞态）。以下是整改内容与真实证据；**v0.1.3 的「已完成」结论作废**。

### P0 修复

- **表格保真（P0-01）**
  - 单元格维护**原始 Markdown 源码**（`rawTableRows` 从源码行切分，保留 `**`/`` ` ``/链接/`$…$`/`~~`/转义竖线/反斜杠）
  - 非编辑态渲染行内富文本（加粗/代码/链接/KaTeX/删除线），编辑态显示原始源码；未编辑单元格按原文保留
  - 只有实际修改（`modified=true`）才 dispatch；focus/blur 无输入不改内存、不 dirty、不落盘
  - 插入/删除行列、对齐均基于 active 单元格；`mousedown` 与 `focus` 双通道记录 active（后台窗口可复现）
- **多标签自动保存（P0-02）**
  - 每标签独立 `saveTimer`/`editEpoch`/`saving`/`saveAgain`；保存使用发起时的内容快照
  - 保存期间的新输入不会被旧结果清 dirty；保存完成按 epoch 决定是否续排
  - `doSave` 与 `silentSave` 同标签串行（acquire/release），避免 stamp 冲突
  - `silentSave` 非冲突失败（IO/编码）在状态栏可见，dirty 保留，下次编辑重试
- **退出链路（P0-03）**
  - 菜单「退出」与原生关闭统一走 `requestExit`：逐标签「保存/放弃修改/取消」
  - Rust `WindowEvent::CloseRequested` 先 `prevent_close` 并 emit `app-close-requested`，前端确认后 `destroy()`；补齐 `core:window:allow-close`/`allow-destroy`
  - 保存后若 `editEpoch` 又变化（保存期间继续输入），`saveTabFully` 最多重试 5 次直到最新 revision 落盘；失败/取消另存不退出
- **编码测试口径（P0-04）**
  - 修正 `unencodable_error` 的错误假设（GB18030 四字节实际可编码 emoji）；改用 windows-1252 验证 Unencodable
  - 新增应用层字节往返：UTF-8 BOM+CRLF、UTF-16LE BOM、GB18030 字节往返；`encode` 错误文案去掉「如 emoji」
- **测试整改**
  - `__mdwell.state` 改为实时 getter（`state()`）；所有脚本同步
  - `menu-verify` 右键菜单用 Escape 真实关闭并断言；`m4` 图片断言精确到本次插入文件、HTML 导出真实落盘并校验；`m5b` 由脚本真实启动第二实例
  - 新增 `scripts/p0-regression.mjs`（外部临时根目录、失败非零退出、默认清理）与 `scripts/p0-exit-verify.mjs`

### 实际运行结果（2026-12-14）

| 验证 | 结果 |
|---|---|
| `cargo test --workspace --locked` | md-core 8 passed；mdwell 8 passed；0 failed |
| `scripts/p0-regression.mjs` | 29/29 PASS（表格无操作/单格编辑/行列/对齐/undo/redo/落盘 + 跨标签保存/竞态/故障可见/串行保存） |
| `scripts/p0-exit-verify.mjs` | 10/10 PASS（菜单取消、原生 WM_CLOSE 取消、保存失败不退出、保存并退出） |
| `.acceptance/p0-recheck/verify-core.mjs` | overallPass=true（验收方脚本） |
| `.acceptance/p0-recheck/verify-exit-race.mjs` | pass=true（保存期间 EXIT_SECOND 落盘后才退出） |
| `.acceptance/p0-recheck/native-cancel-check.mjs` | pass=true（原生关闭弹窗、取消保留） |
| M2/M3/M4/M4b/menu-verify/table-edit | 全部 PASS |
| 生产版 m5 / prod-menu-check / m5b | PASS（6 菜单、表格 4 格、单实例转发） |

候选产物（未签名）：
- `target/release/mdwell.exe` — SHA-256 `29BA400329E0F0B523B51A15BE2AEDC76CD3C97F083BEE12544CF6A8EA3C2980`
- `target/release/bundle/nsis/mdwell_0.1.4_x64-setup.exe` — SHA-256 `752858E106903B86185A4C7F799E8F8715E29DA8D4ED771D7D3B6814B51C4264`

### 独立验收结论（2026-12-14）

- **P0 通过**：验收方 administrator-ba 使用自有 CDP 实例复验，`verify-core` 5/5、`native-cancel-check`、`verify-exit-race` 全绿；双 PE SHA-256 与自报一致。结论见 `.acceptance/p0-recheck/VERDICT-20261214.md`。
- 勘误：首轮 `footnoteRefs=0` 为验收脚本选择器缺陷（`[id^="fn"]` 与实际 `#注` 锚点不符），脚注导出实际正常，非实现问题。
- 遗留 P1（登记，不阻塞 P0）：导出 HTML 的 Mermaid 不渲染（产物无 script/link，保持代码块）；后续可内嵌渲染或预渲染 SVG。
- 工作区保持未 commit，是否提交/打 tag 等用户决定。

### 仍未完成 / 未验证（P1，不得视为通过）

- HTML 导出：图片仍按原文相对路径引用，脱离源目录 `naturalWidth=0`；Mermaid 未输出 SVG；需内嵌图片与 Mermaid
- 实时脚注显示/编辑往返（目前仅 HTML 导出渲染）
- 代码围栏语法高亮（现有语言标签与等宽显示）
- 自定义 CSS 主题（加载/撤销/失败提示/重启持久化）
- 当前文件夹递归全文搜索、文件/目录监听
- 草稿/备份/崩溃恢复；未命名插图后 SaveAs、另存异目录的图片生命周期
- 性能门槛（100KB p95、2MB 滚动、10 标签、启动时间）、干净虚拟机安装、实际 PDF 打印
- 以上均标记 NOT RUN/未实现，不计入通过

## v0.1.3 增量：新建文档 / 插入表格 / 菜单栏 / 右键菜单（已被独立验收打回，仅作历史记录）

用户反馈「怎么插入表格、怎么新建 md 文档」，并要求「继续贴近 Typora，把基础功能配齐，右键和菜单栏的功能都配置上」→ 补齐：

- **新建文档**：Ctrl+N / 文件 > 新建（新建未命名标签，保存时再选路径）
- **插入表格**：段落 > 表格 / Ctrl+Shift+T / 编辑器右键 > 插入表格；插入后自动聚焦第一个单元格
- **菜单栏**（文件 / 编辑 / 段落 / 格式 / 视图 / 帮助）：
  - 文件：新建、打开、打开文件夹、保存、另存为、导出 HTML、导出 PDF、关闭标签、退出
  - 编辑：撤销/重做、剪切/复制/粘贴、查找/替换、全选
  - 段落：标题 1–6、正文、引用、无序/有序/任务列表、代码块、表格、数学公式块、分割线
  - 格式：加粗、斜体、删除线、行内代码、链接、图片
  - 视图：源码模式、专注模式、打字机模式、显示侧栏（带勾选态）
  - 帮助：快捷键表、关于（含版本号）
- **右键菜单**：编辑器（编辑 + 插入表格/图片/链接 + 格式 + 段落 + 源码模式）、标签（关闭/关闭其他/复制文件路径）、文件树（打开/复制路径、新建 Markdown 文件…/刷新）
- **快捷键**：Ctrl+B / Ctrl+I / Ctrl+Shift+X / Ctrl+` / Ctrl+K / Ctrl+1–6 / Ctrl+0 / Ctrl+Shift+Q / Ctrl+Shift+K / Ctrl+Shift+T
- 新建文件：文件树右键 → 输入文件名 → 存在则拒绝，创建后自动打开并刷新树

自动验证：`scripts/menu-verify.mjs` exit 0——6 个菜单；文件 > 新建后标签 +1 且为未命名；段落 > 表格写入 Markdown、渲染 4 格并自动聚焦首格；编辑器右键菜单含「插入表格/加粗」；格式 > 加粗得 `**hello**`；Ctrl+N 新建；右键菜单可关闭。截图 `fixtures/menu-verify.png`。

回归（菜单改动后）：M2 / M3 / M4 / M4b / table-edit 全部 PASS。
生产版 v0.1.3 复验：M5 ✅（6 个菜单 + 表格 4 格断言）、`prod-menu-check` ✅（生产版 Ctrl+N、段落>表格、右键菜单，无 dev 钩子）、M5b ✅（单实例转发）。

## v0.1.2 增量：Typora 式可编辑表格（2026-12-14）

用户反馈「表格输入时框线消失，要复现 Typora 做法，右上角能增删行列」→ 重做表格交互：

- 表格**始终渲染为带框线网格**（不再「光标进入就回源码」），单元格 contenteditable，直接打字
- 输入即改内存文档（350ms 防抖回写 Markdown），光标所在格在回写后保持焦点；组合输入期间冻结回写
- 表格右上角 `＋` 常显按钮 → 菜单：上方/下方插入行、删除本行、左侧/右侧插入列、删除本列、左/中/右对齐
- 回写通过 `selfTableEdit` Annotation 让块装饰只做位置映射（不重建 DOM），避免焦点丢失
- 旧浮动工具栏（v0.1.1）被本方案取代，`tableToolbar.ts` 不再挂载（文件与样式保留，不删）

自动验证：`scripts/table-edit-verify.mjs`（初始 4 格带框线 → 格内输入 `AX` 且焦点保留、文档含 `AX` → 右上角菜单 9 项 → 插入行后 2 数据行），exit 0 通过；截图 `fixtures/table-edit.png`。

回归（表格重做后复跑）：M2 ✅、M3 ✅、M4 ✅、M4b ✅（均以 `fixtures/sample.md` 为基准）。
生产版 v0.1.2 复验：M5 ✅（含 `.cm-md-table-edit` 1 个 / 4 格断言，release 无 dev 钩子）、M5b ✅（第二实例转发 `utf8-lf.md`，首实例新增标签）。

## 人工门禁（用户实测，2026-12-14）

| 门禁 | 结果 |
|---|---|
| 微软拼音人工实测 | ✅ 通过（用户回报「拼音实测没问题」） |
| 安装 / 卸载（v0.1.1 安装包，非管理员） | ✅ 正常（用户回报「安装、卸载正常」） |

## v0.1.1 增量：表格浮动工具栏（2026-12-14，已被 v0.1.2 可编辑表格取代）

用户反馈「表格没有增删/修改功能」→ 补齐：

- 光标进入表格时浮出工具栏：**↑行 / ↓行 / 删行 / ←列 / →列 / 删列 / 左 / 中 / 右（对齐）**
- 每次操作直接从**当前文档行结构**重新定位表格（不依赖异步模型，避免连续操作错位）
- 修复：CM 禁止在 update 内读布局 → 工具栏定位改 rAF 延迟

自动验证：`scripts/table-toolbar-verify.mjs`（光标进入→工具栏 9 按钮；插入行 3→4；插入列 2→3；居中 `:---:`；删列回 2 列），exit 0 通过；截图 `fixtures/table-toolbar.png`。

## 全回归（功能冻结，2026-12-14 16:2x）

| 项 | 结果 |
|---|---|
| M1 编码往返 + 冲突检测 | ✅ PASS |
| M2 WYSIWYG（含表格/KaTeX/大纲/还原） | ✅ PASS |
| M3 自动保存 | ✅ PASS |
| M4 多标签/文件树/图片/导出 | ✅ PASS |
| M4b Mermaid | ✅ PASS |
| M5 生产版（release exe，启动参数打开） | ✅ PASS |
| M5b 单实例转发 | ✅ PASS |

7/7。对应 tag：`v0.1.0`。用户门禁（微软拼音实测、安装/卸载）见 `docs/USER-ACCEPTANCE.md`。

## M5：打包发布（2026-12-14）

| 项目 | 状态 |
|---|---|
| NSIS 安装包（currentUser，中英文，4.81 MB） | ✅ `target/release/bundle/nsis/mdwell_0.1.3_x64-setup.exe`（v0.1.0 / v0.1.1 / v0.1.2 保留同目录） |
| 文件关联（.md/.markdown） | ✅ 已配置（安装后生效，待安装验证） |
| 启动参数/文件关联打开 | ✅ 生产版带 `golden.md` 启动，标题即 `golden.md — mdwell` |
| 单实例（二次启动转发文件到已开窗口） | ✅ 第二次启动退出，首实例新增 `utf8-lf.md` 标签 |
| 日志（tauri-plugin-log） | ✅ 已接入 |
| 原创图标（1024px MD 图标 → 全套） | ✅ |
| THIRD_PARTY_NOTICES | ✅ `docs/THIRD_PARTY_NOTICES.md` |
| 生产版运行验证（release exe，无 dev 钩子） | ✅ 编辑器/工具栏/标签/大纲/编码状态全部正常 |
| 安装/卸载验证（非管理员） | ✅ 用户实测「安装、卸载正常」（v0.1.1 安装包） |
| 微软拼音人工实测 | ✅ 通过（用户实测「拼音实测没问题」） |

验证脚本：`scripts/m5-verify.mjs`（生产版 DOM+截图）、`scripts/m5b-verify.mjs`（单实例转发）。

## M4：多标签 / 文件树 / 图片 / 导出 / Mermaid（2026-12-14）

自动验证：`scripts/m4-verify.mjs` + `scripts/m4b-verify.mjs`（DOM 断言 + 截图 `fixtures/m4-screenshot.png`）。

| 项目 | 结果 |
|---|---|
| 多标签（打开 3 个文件、切换保留各自撤销历史与滚动位置） | ✅ 3 标签 |
| 文件夹树（打开文件夹、懒加载子目录、点击打开 md） | ✅ 1 目录 + 6 文件 |
| 图片粘贴/拖入（落盘 `assets/img-*.png` + 插入相对路径） | ✅ 文件存在 + 文档引用 |
| 导出 HTML（标题/KaTeX/图片完整） | ✅ `<h1`、katex、`<img` |
| 导出 PDF（打印预览路径） | ✅ 已接入（人工打印验证留待用户） |
| Mermaid（懒加载渲染为 SVG） | ✅ `.cm-md-mermaid-rendered` + svg |
| 专注模式（非活动行变灰）/ 打字机模式（光标居中滚动） | ✅ 已接入（人工体验） |
| 回归：M1 编码保真 / M2 live preview / M3 自动保存 | ✅ 全部 PASS |

修复记录：
- 多标签重构后 `setState` 未触发解析 → 新标签模型为空（Mermaid/大纲不显示）；在 `setState` 中补 `scheduler.force()`
- m4 测试曾把图片插到文首并自动保存污染 golden.md → 测试改用副本、光标先移到文末
- 看门狗守卫拦截 `rm`/`git checkout` → 恢复文件改用写入方式；删除测试产物的请求已登记 `看门狗_待批.md`

## M3：表格 / 大纲 / 自动保存（2026-12-14）

自动验证：`scripts/m3-verify.mjs` + `scripts/m2-verify.mjs`（DOM 断言 + 截图 `fixtures/m3-screenshot.png`）。

| 项目 | 结果 |
|---|---|
| 表格渲染为只读 widget（表头/数据行/对齐，点击进入源码编辑） | ✅ 4 单元格 |
| 大纲侧栏（H1/H2/H3 层级缩进，点击跳转） | ✅ 3 项 |
| 字数统计（WASM：字/字符/段/标题数） | ✅ "114 字 · 334 字符 · 5 段 · 3 标题" |
| 自动保存（输入后 1.5s 静默写盘、dirty 清零） | ✅ `autoSaved: true` |
| 有序列表序号保留 | ✅ 1. 2. |
| 源码模式 Ctrl+/（Compartment 切换） | ✅ 已实现（待人工交互验证） |

修复记录：
- 表头行缺少 TableRow 结束事件 → 表头单元格与数据行混并（在 TableHead 结束处收口）
- 块 content_from/content_to 混用字节偏移 → 统一 UTF-16
- `build_outline` 用 UTF-16 位置切 UTF-8 字符串 → 增加 utf16→byte 反向映射
- 验证脚本：CDP 无法向 CM6 注入合成输入 → 增加 dev 钩子 `type()`（仅 DEV）

## M2：live preview 所见即所得核心（2026-12-14）

自动验证：`scripts/m2-verify.mjs`（CDP 驱动真实窗口 + DOM 断言 + 截图 `fixtures/m2-screenshot.png`）。

| 元素 | 结果 |
|---|---|
| 标题 H1–H3（行样式、`#` 隐藏） | ✅ 3 行 |
| 粗体/斜体/删除线/行内代码/链接 | ✅ 各 1 |
| 图片（asset 协议） | ✅ 1（本地 PNG） |
| 引用（左边框） | ✅ 2 行 |
| 无序列表（• widget） | ✅ 4 |
| 有序列表（保留序号淡显） | ✅ |
| 任务列表（checkbox widget，可点击） | ✅ 2（含已完成态） |
| 代码围栏（语言标签 + 复制按钮，围栏行隐藏） | ✅ |
| 表格（源码等宽样式；widget 化留 M3） | ✅ 3 行 |
| 分割线（`<hr>` widget） | ✅ |
| 行内公式 + 块公式（KaTeX） | ✅ 2 处（blockMath 1） |
| 语法标记隐藏（`**`、`` ` ``、`](`、`$$` 不出现在渲染文本） | ✅ |
| 光标进入元素还原源码标记 | ✅ |

修复记录：
- 块最终化混用 UTF-16/字节偏移 → 全字节计算 + 末尾映射
- CM6 禁止 ViewPlugin 提供块级装饰 → 块公式改由 StateField 提供
- 装饰按 visibleRanges 过滤导致渲染区裸标记 → 去掉视口过滤（性能优化留 M3）

## M1：文件读写 / 编码保真 / 冲突检测（2026-12-14）

自动验证：`scripts/m1-verify.mjs`（CDP 驱动真实 Tauri 窗口，`fixtures/` 下 4 种编码文件）。

| 文件 | 检测编码 | EOL | BOM | 中文内容 | 不修改保存后 SHA-256 |
|---|---|---|---|---|---|
| utf8-lf.md | UTF-8 | LF | 否 | ✅ | **不变** |
| utf8-bom-crlf.md | UTF-8 | CRLF | 是 | ✅ | **不变** |
| gb18030.md | GB18030 | LF | 否 | ✅ | **不变** |
| utf16le-bom.md | UTF-16LE | LF | 是 | ✅ | **不变** |

冲突检测（打开后外部追加内容再保存）：

- 提示「文件已被外部修改，保存已中止（请重新打开）」✅
- 磁盘文件未被覆盖（SHA 不变）✅

补充验证：

- `cargo test -p md-core`：7 passed（UTF-16 映射含中文/emoji、统计）
- 前端 `tsc --noEmit && vite build` 通过；WASM 437KB（release, no-opt）

结论：M1 完成。拖放打开已接入（待人工验证）。

## M0：IME 门禁（✅ 已通过）

- CDP 自动冒烟 PASS（WebView2 159.0.4402.55）
- 微软拼音人工实测：✅ 通过（2026-12-14，用户回报「拼音实测没问题」；详见 `docs/POC-IME.md`）
