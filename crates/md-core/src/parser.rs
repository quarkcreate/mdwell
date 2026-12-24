use crate::model::*;
use crate::offsets::Utf16Map;
use pulldown_cmark::{CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd};

/// 行起点索引（字节偏移）。starts[i] = 第 i 行（0-based）的起始字节。
pub struct LineIndex {
    pub starts: Vec<usize>,
}

impl LineIndex {
    pub fn new(s: &str) -> Self {
        let mut starts = vec![0usize];
        for (i, b) in s.bytes().enumerate() {
            if b == b'\n' {
                starts.push(i + 1);
            }
        }
        Self { starts }
    }

    pub fn line_of(&self, byte: usize) -> usize {
        self.starts.partition_point(|&s| s <= byte).saturating_sub(1)
    }

    pub fn line_start(&self, line: usize) -> usize {
        *self.starts.get(line).unwrap_or(&0)
    }

    /// 行结束位置（不含换行符）；越界返回源长度。
    pub fn line_end(&self, line: usize, src_len: usize) -> usize {
        match self.starts.get(line + 1) {
            Some(&next) => (next.saturating_sub(1)).max(self.line_start(line)),
            None => src_len,
        }
    }
}

struct OpenBlock {
    index: usize,
    kind: BlockKind,
    level: Option<u8>,
    ordered: Option<bool>,
    lang: Option<String>,
}

struct OpenInline {
    kind: InlineKind,
    start: usize,
    url: Option<String>,
    title: Option<String>,
    alt: Option<String>,
    tex: Option<String>,
    block_index: u32,
}

#[derive(Default)]
struct TableCollect {
    index: u32,
    alignments: Vec<String>,
    rows: Vec<Vec<String>>,
    row: Vec<String>,
    cell: String,
    in_cell: bool,
    saw_head: bool,
}

pub fn build_options(opts: &ParseOptions) -> Options {
    let mut o = Options::empty();
    if opts.tables {
        o.insert(Options::ENABLE_TABLES);
    }
    if opts.footnotes {
        o.insert(Options::ENABLE_FOOTNOTES);
    }
    if opts.task_lists {
        o.insert(Options::ENABLE_TASKLISTS);
    }
    if opts.strikethrough {
        o.insert(Options::ENABLE_STRIKETHROUGH);
    }
    if opts.math {
        o.insert(Options::ENABLE_MATH);
    }
    o
}

fn heading_level_u8(level: HeadingLevel) -> u8 {
    match level {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}

fn align_name(a: pulldown_cmark::Alignment) -> String {
    match a {
        pulldown_cmark::Alignment::None => "none",
        pulldown_cmark::Alignment::Left => "left",
        pulldown_cmark::Alignment::Center => "center",
        pulldown_cmark::Alignment::Right => "right",
    }
    .to_string()
}

pub fn parse(source: &str, revision: u32, opts: &ParseOptions) -> DocModel {
    let map = Utf16Map::new(source);
    let lines = LineIndex::new(source);
    let src_len = source.len();

    let mut blocks: Vec<BlockSpan> = Vec::new();
    let mut inlines: Vec<InlineSpan> = Vec::new();
    let mut tables: Vec<TableModel> = Vec::new();
    let mut math_blocks: Vec<MathBlock> = Vec::new();
    let mut images: Vec<ImageRef> = Vec::new();

    let mut block_stack: Vec<OpenBlock> = Vec::new();
    let mut list_stack: Vec<bool> = Vec::new();
    let mut inline_stack: Vec<OpenInline> = Vec::new();
    let mut table: Option<TableCollect> = None;

    let parser = Parser::new_ext(source, build_options(opts)).into_offset_iter();

    for (event, range) in parser {
        let (bfrom, bto) = (range.start.min(src_len), range.end.min(src_len));

        match event {
            // ── 块级开始 ──
            Event::Start(tag) => match tag {
                Tag::Paragraph => {
                    push_block(&mut blocks, &mut block_stack, BlockKind::Paragraph, bfrom);
                }
                Tag::Heading { level, .. } => {
                    let idx = push_block(&mut blocks, &mut block_stack, BlockKind::Heading, bfrom);
                    block_stack.last_mut().unwrap().level = Some(heading_level_u8(level));
                    blocks[idx].heading_level = Some(heading_level_u8(level));
                }
                Tag::BlockQuote(_) => {
                    push_block(&mut blocks, &mut block_stack, BlockKind::Blockquote, bfrom);
                }
                Tag::Item => {
                    let idx = push_block(&mut blocks, &mut block_stack, BlockKind::ListItem, bfrom);
                    blocks[idx].list_ordered = list_stack.last().copied();
                }
                Tag::List(start) => {
                    list_stack.push(start.is_some());
                }
                Tag::CodeBlock(info) => {
                    let (lang, kind) = match &info {
                        CodeBlockKind::Fenced(s) => {
                            let l = s.split_whitespace().next().unwrap_or("").to_string();
                            let kind = if l.eq_ignore_ascii_case("mermaid") {
                                BlockKind::Mermaid
                            } else {
                                BlockKind::CodeBlock
                            };
                            (if l.is_empty() { None } else { Some(l) }, kind)
                        }
                        CodeBlockKind::Indented => (None, BlockKind::CodeBlock),
                    };
                    let idx = push_block(&mut blocks, &mut block_stack, kind, bfrom);
                    block_stack.last_mut().unwrap().lang = lang.clone();
                    blocks[idx].code_lang = lang;
                }
                Tag::Table(aligns) => {
                    let idx = push_block(&mut blocks, &mut block_stack, BlockKind::Table, bfrom);
                    let t = TableCollect {
                        index: tables.len() as u32,
                        alignments: aligns.iter().map(|a| align_name(*a)).collect(),
                        ..Default::default()
                    };
                    tables.push(TableModel {
                        index: t.index,
                        alignments: t.alignments.clone(),
                        header: Vec::new(),
                        rows: Vec::new(),
                        from: map.map(bfrom),
                        to: map.map(bto),
                    });
                    blocks[idx].table_index = Some(t.index);
                    table = Some(t);
                }
                Tag::TableHead => {
                    if let Some(t) = table.as_mut() {
                        t.saw_head = true;
                    }
                }
                Tag::TableRow => {}
                Tag::TableCell => {
                    if let Some(t) = table.as_mut() {
                        t.in_cell = true;
                        t.cell.clear();
                    }
                }
                Tag::FootnoteDefinition(_) => {
                    push_block(&mut blocks, &mut block_stack, BlockKind::FootnoteDef, bfrom);
                }
                Tag::HtmlBlock => {
                    push_block(&mut blocks, &mut block_stack, BlockKind::HtmlBlock, bfrom);
                }
                Tag::Strong => push_inline(
                    &mut inline_stack,
                    InlineKind::Strong,
                    bfrom,
                    &block_stack,
                    None,
                ),
                Tag::Emphasis => push_inline(
                    &mut inline_stack,
                    InlineKind::Em,
                    bfrom,
                    &block_stack,
                    None,
                ),
                Tag::Strikethrough => push_inline(
                    &mut inline_stack,
                    InlineKind::Strike,
                    bfrom,
                    &block_stack,
                    None,
                ),
                Tag::Link {
                    dest_url, title, ..
                } => push_inline(
                    &mut inline_stack,
                    InlineKind::Link,
                    bfrom,
                    &block_stack,
                    Some((dest_url.to_string(), title.to_string())),
                ),
                Tag::Image {
                    dest_url, title, ..
                } => push_inline(
                    &mut inline_stack,
                    InlineKind::Image,
                    bfrom,
                    &block_stack,
                    Some((dest_url.to_string(), title.to_string())),
                ),
                _ => {}
            },

            // ── 块级结束 / 行内结束 ──
            Event::End(tag) => match tag {
                TagEnd::Paragraph
                | TagEnd::Heading(_)
                | TagEnd::BlockQuote(_)
                | TagEnd::Item
                | TagEnd::CodeBlock
                | TagEnd::Table
                | TagEnd::FootnoteDefinition
                | TagEnd::HtmlBlock => {
                    if !block_stack.is_empty() {
                        let ob = block_stack.pop().unwrap();
                        // 先写入字节偏移，finalize 内部按字节计算，最后统一映射为 UTF-16
                        blocks[ob.index].from = bfrom as u32;
                        blocks[ob.index].to = bto as u32;
                        finalize_block(source, &lines, &map, &mut blocks[ob.index], ob.kind, ob.level, ob.lang);
                        if ob.kind == BlockKind::Table {
                            if let Some(t) = table.take() {
                                let tm = &mut tables[t.index as usize];
                                tm.from = map.map(bfrom);
                                tm.to = map.map(bto);
                                if t.saw_head && !t.rows.is_empty() {
                                    tm.header = t.rows[0].clone();
                                    tm.rows = t.rows[1..].to_vec();
                                } else {
                                    tm.header = Vec::new();
                                    tm.rows = t.rows.clone();
                                }
                            }
                        }
                    }
                }
                TagEnd::List(_) => {
                    list_stack.pop();
                }
                TagEnd::TableHead => {
                    // 表头行没有 TableRow 结束事件，在这里收口
                    if let Some(t) = table.as_mut() {
                        if !t.row.is_empty() {
                            t.rows.push(std::mem::take(&mut t.row));
                        }
                    }
                }
                TagEnd::TableRow => {
                    if let Some(t) = table.as_mut() {
                        if !t.row.is_empty() {
                            t.rows.push(std::mem::take(&mut t.row));
                        }
                    }
                }
                TagEnd::TableCell => {
                    if let Some(t) = table.as_mut() {
                        let cell = std::mem::take(&mut t.cell);
                        t.row.push(cell.trim().to_string());
                        t.in_cell = false;
                    }
                }
                TagEnd::Strong | TagEnd::Emphasis | TagEnd::Strikethrough | TagEnd::Link
                | TagEnd::Image => {
                    if let Some(oi) = inline_stack.pop() {
                        let block_index = block_stack.last().map(|b| b.index as u32).unwrap_or(0);
                        let mut span = InlineSpan {
                            kind: oi.kind,
                            from: map.map(oi.start),
                            to: map.map(bto),
                            content_from: map.map(oi.start),
                            content_to: map.map(bto),
                            marker_ranges: Vec::new(),
                            block_index,
                            url: oi.url,
                            title: oi.title,
                            alt: oi.alt,
                            tex: oi.tex,
                        };
                        let (cf, ct, marks) =
                            inline_marks(source, oi.start, bto, span.kind);
                        span.content_from = map.map(cf);
                        span.content_to = map.map(ct);
                        span.marker_ranges = marks
                            .into_iter()
                            .map(|(f, t)| Range::new(map.map(f), map.map(t)))
                            .collect();
                        if span.kind == InlineKind::Image {
                            let alt = slice(source, cf, ct).to_string();
                            images.push(ImageRef {
                                from: span.from,
                                to: span.to,
                                src: span.url.clone().unwrap_or_default(),
                                alt: alt.clone(),
                                title: span.title.clone().unwrap_or_default(),
                            });
                            span.alt = Some(alt);
                        }
                        inlines.push(span);
                    }
                }
                _ => {}
            },

            // ── 完整事件（无 Start/End）──
            Event::Code(code) => {
                let block_index = block_stack.last().map(|b| b.index as u32).unwrap_or(0);
                let mut span = InlineSpan {
                    kind: InlineKind::Code,
                    from: map.map(bfrom),
                    to: map.map(bto),
                    content_from: map.map(bfrom),
                    content_to: map.map(bto),
                    marker_ranges: Vec::new(),
                    block_index,
                    url: None,
                    title: None,
                    alt: None,
                    tex: Some(code.to_string()),
                };
                let (cf, ct, marks) = inline_marks(source, bfrom, bto, InlineKind::Code);
                span.content_from = map.map(cf);
                span.content_to = map.map(ct);
                span.marker_ranges = marks
                    .into_iter()
                    .map(|(f, t)| Range::new(map.map(f), map.map(t)))
                    .collect();
                inlines.push(span);
            }
            Event::InlineMath(tex) => {
                let block_index = block_stack.last().map(|b| b.index as u32).unwrap_or(0);
                let (cf, ct, marks) = inline_marks(source, bfrom, bto, InlineKind::InlineMath);
                inlines.push(InlineSpan {
                    kind: InlineKind::InlineMath,
                    from: map.map(bfrom),
                    to: map.map(bto),
                    content_from: map.map(cf),
                    content_to: map.map(ct),
                    marker_ranges: marks
                        .into_iter()
                        .map(|(f, t)| Range::new(map.map(f), map.map(t)))
                        .collect(),
                    block_index,
                    url: None,
                    title: None,
                    alt: None,
                    tex: Some(tex.to_string()),
                });
            }
            Event::DisplayMath(tex) => {
                let mut b = BlockSpan::new(BlockKind::MathBlock, map.map(bfrom), map.map(bto));
                b.line_from = lines.line_of(bfrom) as u32;
                b.line_to = lines.line_of(bto.saturating_sub(1).max(bfrom)) as u32;
                b.math_index = Some(math_blocks.len() as u32);
                b.content_from = Some(map.map(bfrom));
                b.content_to = Some(map.map(bto));
                math_blocks.push(MathBlock {
                    index: math_blocks.len() as u32,
                    tex: tex.to_string(),
                    from: map.map(bfrom),
                    to: map.map(bto),
                });
                blocks.push(b);
            }
            Event::Rule => {
                let mut b = BlockSpan::new(BlockKind::Hr, map.map(bfrom), map.map(bto));
                b.line_from = lines.line_of(bfrom) as u32;
                b.line_to = lines.line_of(bto.saturating_sub(1).max(bfrom)) as u32;
                blocks.push(b);
            }
            Event::TaskListMarker(checked) => {
                if let Some(ob) = block_stack.last() {
                    blocks[ob.index].task_checked = Some(checked);
                }
            }
            Event::FootnoteReference(name) => {
                let block_index = block_stack.last().map(|b| b.index as u32).unwrap_or(0);
                let (cf, ct, marks) = inline_marks(source, bfrom, bto, InlineKind::FootnoteRef);
                inlines.push(InlineSpan {
                    kind: InlineKind::FootnoteRef,
                    from: map.map(bfrom),
                    to: map.map(bto),
                    content_from: map.map(cf),
                    content_to: map.map(ct),
                    marker_ranges: marks
                        .into_iter()
                        .map(|(f, t)| Range::new(map.map(f), map.map(t)))
                        .collect(),
                    block_index,
                    url: None,
                    title: None,
                    alt: None,
                    tex: Some(name.to_string()),
                });
            }
            Event::Text(text) => {
                if let Some(t) = table.as_mut() {
                    if t.in_cell {
                        t.cell.push_str(&text);
                    }
                }
            }
            _ => {}
        }
    }

    // 兜底：未闭合的块（正常不会发生）
    while let Some(ob) = block_stack.pop() {
        let b = &mut blocks[ob.index];
        b.from = b.from.min(b.to);
        finalize_block(source, &lines, &map, b, ob.kind, ob.level, ob.lang);
    }

    let outline = build_outline(source, &blocks);
    let mut stats = crate::stats::compute(source);
    stats.paragraphs = blocks
        .iter()
        .filter(|b| b.kind == BlockKind::Paragraph)
        .count() as u32;

    DocModel {
        revision,
        blocks,
        inlines,
        outline,
        stats,
        tables,
        math_blocks,
        images,
    }
}

fn push_block(
    blocks: &mut Vec<BlockSpan>,
    stack: &mut Vec<OpenBlock>,
    kind: BlockKind,
    from: usize,
) -> usize {
    blocks.push(BlockSpan::new(kind, from as u32, from as u32));
    let index = blocks.len() - 1;
    stack.push(OpenBlock {
        index,
        kind,
        level: None,
        ordered: None,
        lang: None,
    });
    index
}

fn push_inline(
    stack: &mut Vec<OpenInline>,
    kind: InlineKind,
    from: usize,
    blocks: &[OpenBlock],
    link: Option<(String, String)>,
) {
    let (url, title) = match link {
        Some((u, t)) => (Some(u), Some(t)),
        None => (None, None),
    };
    stack.push(OpenInline {
        kind,
        start: from,
        url,
        title,
        alt: None,
        tex: None,
        block_index: blocks.last().map(|b| b.index as u32).unwrap_or(0),
    });
}

fn slice(s: &str, from: usize, to: usize) -> &str {
    let from = from.min(s.len());
    let to = to.min(s.len()).max(from);
    &s[from..to]
}

fn finalize_block(
    source: &str,
    lines: &LineIndex,
    map: &Utf16Map,
    b: &mut BlockSpan,
    kind: BlockKind,
    level: Option<u8>,
    lang: Option<String>,
) {
    let src_len = source.len();
    let from = (b.from as usize).min(src_len);
    let to = (b.to as usize).min(src_len).max(from);
    b.line_from = lines.line_of(from) as u32;
    b.line_to = lines.line_of(to.saturating_sub(1).max(from)) as u32;
    if level.is_some() {
        b.heading_level = level;
    }

    match kind {
        BlockKind::Heading => {
            let lf = b.line_from as usize;
            let ls = lines.line_start(lf);
            let le = lines.line_end(lf, src_len);
            let line = &source[ls..le];
            let mut i = 0usize;
            let bytes = line.as_bytes();
            while i < bytes.len() && bytes[i] == b' ' {
                i += 1;
            }
            let mut h = 0usize;
            while i + h < bytes.len() && bytes[i + h] == b'#' {
                h += 1;
            }
            if h > 0 {
                let mut j = i + h;
                while j < bytes.len() && (bytes[j] == b' ' || bytes[j] == b'\t') {
                    j += 1;
                }
                b.marker_ranges.push(Range::new(map.map(ls + i), map.map(ls + j)));
                b.content_from = Some(map.map(ls + j));
                // 去掉行尾可选的 # 串
                let mut end = le;
                let lb = source.as_bytes();
                while end > ls + j && (lb[end - 1] == b'#' || lb[end - 1] == b' ') {
                    end -= 1;
                }
                b.content_to = Some(map.map(end));
            } else {
                // Setext：正文到下一行
                b.content_from = Some(map.map(ls));
                b.content_to = Some(map.map(le));
            }
        }
        BlockKind::Blockquote => {
            for l in b.line_from..=b.line_to {
                let ls = lines.line_start(l as usize);
                let le = lines.line_end(l as usize, src_len);
                let line = &source[ls..le];
                let bytes = line.as_bytes();
                let mut i = 0usize;
                while i < bytes.len() && bytes[i] == b' ' && i < 3 {
                    i += 1;
                }
                if i < bytes.len() && bytes[i] == b'>' {
                    let mut end = i + 1;
                    if end < bytes.len() && bytes[end] == b' ' {
                        end += 1;
                    }
                    b.marker_ranges.push(Range::new(map.map(ls + i), map.map(ls + end)));
                }
            }
            b.content_from = Some(map.map(b.from as usize));
            b.content_to = Some(map.map(b.to as usize));
        }
        BlockKind::ListItem => {
            let lf = b.line_from as usize;
            let ls = lines.line_start(lf);
            let le = lines.line_end(lf, src_len);
            let line = &source[ls..le];
            let bytes = line.as_bytes();
            let mut i = 0usize;
            while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
                i += 1;
            }
            let bullet_end = if i < bytes.len() && matches!(bytes[i], b'-' | b'*' | b'+') {
                let mut e = i + 1;
                while e < bytes.len() && (bytes[e] == b' ' || bytes[e] == b'\t') {
                    e += 1;
                }
                Some(e)
            } else {
                let mut d = i;
                while d < bytes.len() && bytes[d].is_ascii_digit() {
                    d += 1;
                }
                if d > i && d < bytes.len() && (bytes[d] == b'.' || bytes[d] == b')') {
                    let mut e = d + 1;
                    while e < bytes.len() && (bytes[e] == b' ' || bytes[e] == b'\t') {
                        e += 1;
                    }
                    Some(e)
                } else {
                    None
                }
            };
            if let Some(be) = bullet_end {
                b.marker_ranges.push(Range::new(map.map(ls + i), map.map(ls + be)));
                // 任务框 [ ] / [x]
                if be + 2 < bytes.len() && bytes[be] == b'[' && bytes[be + 2] == b']' {
                    let mut e2 = be + 3;
                    if e2 < bytes.len() && bytes[e2] == b' ' {
                        e2 += 1;
                    }
                    b.marker_ranges.push(Range::new(map.map(ls + be), map.map(ls + e2)));
                }
                b.content_from = Some(map.map(ls + be));
            } else {
                b.content_from = Some(map.map(ls));
            }
            b.content_to = Some(map.map(b.to as usize));
        }
        BlockKind::CodeBlock | BlockKind::Mermaid => {
            let lf = b.line_from as usize;
            let lt = b.line_to as usize;
            let first_s = lines.line_start(lf);
            let first_e = lines.line_end(lf, src_len);
            let first = &source[first_s..first_e];
            let fenced = first.trim_start().starts_with("```")
                || first.trim_start().starts_with("~~~");
            if fenced {
                let last_s = lines.line_start(lt);
                let last_e = lines.line_end(lt, src_len);
                if lt > lf {
                    b.marker_ranges
                        .push(Range::new(map.map(first_s), map.map(first_e)));
                    b.marker_ranges
                        .push(Range::new(map.map(last_s), map.map(last_e)));
                    b.content_from = Some(map.map((first_e + 1).min(to)));
                    b.content_to = Some(map.map(last_s.max(first_e + 1).min(to)));
                } else {
                    b.marker_ranges
                        .push(Range::new(map.map(first_s), map.map(first_e)));
                    b.content_from = Some(map.map(first_e));
                    b.content_to = Some(map.map(first_e));
                }
                // 语言取自 info string
                let info = first.trim_start().trim_start_matches(['`', '~']).trim();
                let lang = info.split_whitespace().next().unwrap_or("");
                if !lang.is_empty() {
                    b.code_lang = Some(lang.to_string());
                }
            } else {
                b.content_from = Some(b.from);
                b.content_to = Some(b.to);
            }
            let _ = lang;
        }
        BlockKind::FootnoteDef => {
            let lf = b.line_from as usize;
            let ls = lines.line_start(lf);
            let le = lines.line_end(lf, src_len);
            let line = &source[ls..le];
            if let Some(close) = line.find("]:") {
                b.marker_ranges
                    .push(Range::new(map.map(ls), map.map(ls + close + 2)));
                b.content_from = Some(map.map(ls + close + 2));
            } else {
                b.content_from = Some(map.map(b.from as usize));
            }
            b.content_to = Some(map.map(b.to as usize));
        }
        BlockKind::Table | BlockKind::Hr | BlockKind::HtmlBlock | BlockKind::Paragraph => {
            b.content_from = Some(map.map(b.from as usize));
            b.content_to = Some(map.map(b.to as usize));
        }
        BlockKind::MathBlock => {
            b.content_from = Some(map.map(b.from as usize));
            b.content_to = Some(map.map(b.to as usize));
        }
    }

    // 字节偏移 → UTF-16（必须最后做：上面的行扫描全部基于字节偏移）
    b.from = map.map(b.from as usize);
    b.to = map.map(b.to as usize);
}

/// 计算行内元素的 content 范围与 marker 范围（字节偏移）。
fn inline_marks(
    source: &str,
    from: usize,
    to: usize,
    kind: InlineKind,
) -> (usize, usize, Vec<(usize, usize)>) {
    let s = slice(source, from, to);
    let len = s.len();
    let b = s.as_bytes();
    let none = (from, to, Vec::new());

    match kind {
        InlineKind::Strong => {
            if len >= 4 && (&s[..2] == "**" || &s[..2] == "__") && (&s[len - 2..] == "**" || &s[len - 2..] == "__") {
                (
                    from + 2,
                    to - 2,
                    vec![(from, from + 2), (to - 2, to)],
                )
            } else {
                none
            }
        }
        InlineKind::Em => {
            if len >= 2 && (&s[..1] == "*" || &s[..1] == "_") && (&s[len - 1..] == "*" || &s[len - 1..] == "_") {
                (from + 1, to - 1, vec![(from, from + 1), (to - 1, to)])
            } else {
                none
            }
        }
        InlineKind::Strike => {
            if len >= 4 && &s[..2] == "~~" && &s[len - 2..] == "~~" {
                (from + 2, to - 2, vec![(from, from + 2), (to - 2, to)])
            } else {
                none
            }
        }
        InlineKind::Code => {
            let mut n = 0usize;
            while n < len && b[n] == b'`' {
                n += 1;
            }
            let mut m = 0usize;
            while m < len && b[len - 1 - m] == b'`' {
                m += 1;
            }
            if n > 0 && m > 0 && n + m <= len {
                (from + n, to - m, vec![(from, from + n), (to - m, to)])
            } else {
                none
            }
        }
        InlineKind::Link => {
            if len >= 2 && b[0] == b'[' {
                // [text](url) / [text][ref]
                if let Some(close) = s[1..].find(']').map(|i| i + 1) {
                    (from + 1, from + close, vec![(from, from + 1), (from + close, to)])
                } else {
                    none
                }
            } else {
                none
            }
        }
        InlineKind::Image => {
            if len >= 3 && b[0] == b'!' && b[1] == b'[' {
                if let Some(close) = s[2..].find(']').map(|i| i + 2) {
                    (from + 2, from + close, vec![(from, from + 2), (from + close, to)])
                } else {
                    none
                }
            } else {
                none
            }
        }
        InlineKind::InlineMath => {
            if len >= 2 && b[0] == b'$' && b[len - 1] == b'$' {
                (from + 1, to - 1, vec![(from, from + 1), (to - 1, to)])
            } else {
                none
            }
        }
        InlineKind::FootnoteRef => {
            if len >= 3 && &s[..2] == "[^" && b[len - 1] == b']' {
                (from + 2, to - 1, vec![(from, from + 2), (to - 1, to)])
            } else {
                none
            }
        }
    }
}

fn utf16_to_byte(s: &str, target: u32) -> usize {
    let mut u16pos = 0u32;
    for (b, ch) in s.char_indices() {
        if u16pos >= target {
            return b;
        }
        u16pos += ch.len_utf16() as u32;
    }
    s.len()
}

fn build_outline(source: &str, blocks: &[BlockSpan]) -> Vec<Heading> {
    let mut out = Vec::new();
    for b in blocks {
        if b.kind != BlockKind::Heading {
            continue;
        }
        let (cf, ct) = match (b.content_from, b.content_to) {
            (Some(f), Some(t)) => (utf16_to_byte(source, f), utf16_to_byte(source, t)),
            _ => continue,
        };
        let text = source
            .get(cf..ct.min(source.len()))
            .unwrap_or("")
            .trim()
            .trim_end_matches('#')
            .trim()
            .to_string();
        out.push(Heading {
            level: b.heading_level.unwrap_or(1),
            text,
            from: b.from,
            line: b.line_from,
        });
    }
    out
}

#[cfg(test)]
mod table_debug_tests {
    #[test]
    fn debug_table_events() {
        use pulldown_cmark::{Options, Parser};
        let src = "| A | B |\n| --- | --- |\n| 1 | 2 |\n";
        let mut o = Options::empty();
        o.insert(Options::ENABLE_TABLES);
        for (ev, r) in Parser::new_ext(src, o).into_offset_iter() {
            println!("{:?} {:?}", ev, r);
        }
    }
}
