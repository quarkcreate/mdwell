use serde::{Deserialize, Serialize};

/// 所有位置均为 UTF-16 code unit（与 CodeMirror 的 doc 索引一致）。
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Range {
    pub from: u32,
    pub to: u32,
}

impl Range {
    pub fn new(from: u32, to: u32) -> Self {
        Self { from, to }
    }

    pub fn len(&self) -> u32 {
        self.to.saturating_sub(self.from)
    }

    pub fn is_empty(&self) -> bool {
        self.to <= self.from
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct ParseOptions {
    pub tables: bool,
    pub math: bool,
    pub footnotes: bool,
    pub task_lists: bool,
    pub strikethrough: bool,
    pub heading_ids: bool,
}

impl Default for ParseOptions {
    fn default() -> Self {
        Self {
            tables: true,
            math: true,
            footnotes: true,
            task_lists: true,
            strikethrough: true,
            heading_ids: true,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum BlockKind {
    Paragraph,
    Heading,
    Blockquote,
    ListItem,
    CodeBlock,
    Table,
    MathBlock,
    Mermaid,
    Hr,
    HtmlBlock,
    FootnoteDef,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BlockSpan {
    pub kind: BlockKind,
    pub from: u32,
    pub to: u32,
    /// 0-based 行号（含）
    pub line_from: u32,
    /// 0-based 行号（含）
    pub line_to: u32,
    pub marker_ranges: Vec<Range>,
    pub content_from: Option<u32>,
    pub content_to: Option<u32>,
    pub heading_level: Option<u8>,
    pub code_lang: Option<String>,
    pub table_index: Option<u32>,
    pub math_index: Option<u32>,
    pub list_ordered: Option<bool>,
    pub task_checked: Option<bool>,
}

impl BlockSpan {
    pub fn new(kind: BlockKind, from: u32, to: u32) -> Self {
        Self {
            kind,
            from,
            to,
            line_from: 0,
            line_to: 0,
            marker_ranges: Vec::new(),
            content_from: None,
            content_to: None,
            heading_level: None,
            code_lang: None,
            table_index: None,
            math_index: None,
            list_ordered: None,
            task_checked: None,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum InlineKind {
    Em,
    Strong,
    Strike,
    Code,
    Link,
    Image,
    InlineMath,
    FootnoteRef,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct InlineSpan {
    pub kind: InlineKind,
    pub from: u32,
    pub to: u32,
    pub content_from: u32,
    pub content_to: u32,
    pub marker_ranges: Vec<Range>,
    pub block_index: u32,
    pub url: Option<String>,
    pub title: Option<String>,
    pub alt: Option<String>,
    pub tex: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Heading {
    pub level: u8,
    pub text: String,
    pub from: u32,
    pub line: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub chars: u32,
    pub chars_no_spaces: u32,
    pub latin_words: u32,
    pub cjk_chars: u32,
    pub words: u32,
    pub paragraphs: u32,
    pub reading_minutes: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TableModel {
    pub index: u32,
    pub alignments: Vec<String>,
    pub header: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub from: u32,
    pub to: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MathBlock {
    pub index: u32,
    pub tex: String,
    pub from: u32,
    pub to: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ImageRef {
    pub from: u32,
    pub to: u32,
    pub src: String,
    pub alt: String,
    pub title: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DocModel {
    pub revision: u32,
    pub blocks: Vec<BlockSpan>,
    pub inlines: Vec<InlineSpan>,
    pub outline: Vec<Heading>,
    pub stats: Stats,
    pub tables: Vec<TableModel>,
    pub math_blocks: Vec<MathBlock>,
    pub images: Vec<ImageRef>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct RenderOptions {
    pub tables: bool,
    pub math: bool,
    pub footnotes: bool,
    pub task_lists: bool,
    pub strikethrough: bool,
}

impl Default for RenderOptions {
    fn default() -> Self {
        Self {
            tables: true,
            math: true,
            footnotes: true,
            task_lists: true,
            strikethrough: true,
        }
    }
}
