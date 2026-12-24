# 第三方组件与许可证（THIRD PARTY NOTICES）

mdwell 使用以下开源组件。各组件版权归其作者所有，按对应许可证使用。

## Rust 组件

| 组件 | 许可证 |
| --- | --- |
| Tauri（含 tauri-plugin-dialog / single-instance / log 等） | MIT OR Apache-2.0 |
| pulldown-cmark | MIT |
| serde / serde_json | MIT OR Apache-2.0 |
| thiserror | MIT OR Apache-2.0 |
| encoding_rs | (Apache-2.0 OR MIT) AND BSD-3-Clause |
| chardetng | Apache-2.0 OR MIT |
| sha2 | MIT OR Apache-2.0 |
| hex | MIT OR Apache-2.0 |
| tempfile | MIT OR Apache-2.0 |
| dunce | MIT OR Apache-2.0 |
| base64 | MIT OR Apache-2.0 |
| image | MIT OR Apache-2.0 |
| wasm-bindgen / js-sys | MIT OR Apache-2.0 |
| serde-wasm-bindgen | MIT |
| unicode-segmentation | MIT OR Apache-2.0 |
| console_error_panic_hook | MIT OR Apache-2.0 |

## 前端组件

| 组件 | 许可证 |
|---|---|
| CodeMirror 6（@codemirror/*、@lezer/*） | MIT |
| KaTeX | MIT（字体：SIL OFL-1.1） |
| Mermaid | MIT |
| @tauri-apps/api / plugin-dialog | MIT OR Apache-2.0 |

Mermaid 产物还打包了其部分运行期子依赖，主要包括：d3（ISC）、DOMPurify（MPL-2.0 OR Apache-2.0）、cytoscape（MIT）、elkjs（EPL-2.0 OR GPL-3.0-or-later）、dagre-d3-es / marked / khroma / stylis / dayjs / roughjs（MIT）、chevrotain（Apache-2.0）。完整清单与许可文本见各依赖包自带文件。

## 说明

- 本项目不使用 Typora 的任何代码、CSS、图标或字体；产品名、图标与样式均为原创。
- KaTeX 随附字体（Computer Modern 等）按 SIL Open Font License 1.1 分发，
  其许可声明随 KaTeX 包提供。
- 发布安装包时请附带本文件；如引入新依赖，请同步更新此清单。
