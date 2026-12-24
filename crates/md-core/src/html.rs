use crate::model::{ParseOptions, RenderOptions};
use crate::parser::build_options;
use pulldown_cmark::{html, Options, Parser};

pub fn render(source: &str, opts: &RenderOptions) -> String {
    let mut options = Options::empty();
    if opts.tables {
        options.insert(Options::ENABLE_TABLES);
    }
    if opts.footnotes {
        options.insert(Options::ENABLE_FOOTNOTES);
    }
    if opts.task_lists {
        options.insert(Options::ENABLE_TASKLISTS);
    }
    if opts.strikethrough {
        options.insert(Options::ENABLE_STRIKETHROUGH);
    }
    if opts.math {
        options.insert(Options::ENABLE_MATH);
    }

    let parser = Parser::new_ext(source, options);
    let mut out = String::with_capacity(source.len() * 2);
    html::push_html(&mut out, parser);
    out
}

/// 与导出渲染保持一致：用同一套选项从 ParseOptions 构造。
pub fn render_with_parse_options(source: &str, opts: &ParseOptions) -> String {
    let parser = Parser::new_ext(source, build_options(opts));
    let mut out = String::with_capacity(source.len() * 2);
    html::push_html(&mut out, parser);
    out
}
