import init, {
  parseDocument,
  renderHtml,
  outline,
  stats,
  coreVersion,
} from "./pkg/md_core.js";
import type { DocModel, ParseOptions } from "./types";
import { DEFAULT_PARSE_OPTIONS } from "./types";

let ready: Promise<void> | null = null;

export function initCore(): Promise<void> {
  if (!ready) {
    ready = init().then(() => {
      console.info("[md-core] wasm ready, version", coreVersion());
    });
  }
  return ready;
}

export async function parseMarkdown(
  source: string,
  revision: number,
  opts: ParseOptions = DEFAULT_PARSE_OPTIONS,
): Promise<DocModel> {
  await initCore();
  return parseDocument(source, revision, opts) as DocModel;
}

export { renderHtml, outline, stats, coreVersion };
