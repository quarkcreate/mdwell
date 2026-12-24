use crate::model::*;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

#[wasm_bindgen(js_name = parseDocument)]
pub fn parse_document(source: &str, revision: u32, options: JsValue) -> Result<JsValue, JsError> {
    let opts: ParseOptions = if options.is_undefined() || options.is_null() {
        ParseOptions::default()
    } else {
        serde_wasm_bindgen::from_value(options).unwrap_or_default()
    };
    let model = crate::parse(source, revision, &opts);
    serde_wasm_bindgen::to_value(&model).map_err(|e| JsError::new(&e.to_string()))
}

#[wasm_bindgen(js_name = renderHtml)]
pub fn render_html_js(source: &str, options: JsValue) -> Result<String, JsError> {
    let opts: RenderOptions = if options.is_undefined() || options.is_null() {
        RenderOptions { tables: true, math: true, footnotes: true, task_lists: true, strikethrough: true }
    } else {
        serde_wasm_bindgen::from_value(options).unwrap_or_default()
    };
    Ok(crate::render_html(source, &opts))
}

#[wasm_bindgen(js_name = outline)]
pub fn outline_js(source: &str) -> Result<JsValue, JsError> {
    serde_wasm_bindgen::to_value(&crate::outline(source))
        .map_err(|e| JsError::new(&e.to_string()))
}

#[wasm_bindgen(js_name = stats)]
pub fn stats_js(source: &str) -> Result<JsValue, JsError> {
    serde_wasm_bindgen::to_value(&crate::compute_stats(source))
        .map_err(|e| JsError::new(&e.to_string()))
}

#[wasm_bindgen(js_name = coreVersion)]
pub fn core_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}
