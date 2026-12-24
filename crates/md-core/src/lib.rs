pub mod html;
pub mod model;
pub mod offsets;
pub mod parser;
pub mod stats;

#[cfg(target_arch = "wasm32")]
mod wasm_api;

pub use model::*;

pub fn parse(source: &str, revision: u32, opts: &ParseOptions) -> DocModel {
    parser::parse(source, revision, opts)
}

pub fn outline(source: &str) -> Vec<Heading> {
    parse(source, 0, &ParseOptions::default()).outline
}

pub fn compute_stats(source: &str) -> Stats {
    let mut s = stats::compute(source);
    // 段落数用解析结果补上（避免两套判定）
    s.paragraphs = parse(source, 0, &ParseOptions::default())
        .blocks
        .iter()
        .filter(|b| b.kind == BlockKind::Paragraph)
        .count() as u32;
    s
}

pub fn render_html(source: &str, opts: &RenderOptions) -> String {
    html::render(source, opts)
}
