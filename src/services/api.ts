import { invoke } from "@tauri-apps/api/core";

export type Eol = "lf" | "crlf" | "cr";

export interface FileStamp {
  mtimeMs: number;
  size: number;
  sha256: string;
}

export interface Warning {
  code: string;
  params: Record<string, unknown>;
}

export interface FilePayload {
  path: string;
  content: string;
  encoding: string;
  bom: boolean;
  eol: Eol;
  stamp: FileStamp;
  size: number;
  warnings: Warning[];
  /** 解码出现替换字符（有损），前端必须暂停自动保存并要求手动确认 */
  lossy: boolean;
}

export interface WriteFileRequest {
  path: string;
  content: string;
  encoding: string;
  bom: boolean;
  eol: Eol;
  expected?: FileStamp | null;
  allowEmpty?: boolean;
}

export interface WriteResult {
  stamp: FileStamp;
  bytesWritten: number;
}

export interface AppErrorPayload {
  kind: string;
  /** 稳定错误码（由前端 i18n 渲染文案） */
  code: string;
  params: Record<string, unknown>;
}

export function isAppError(e: unknown): e is AppErrorPayload {
  return (
    typeof e === "object" &&
    e !== null &&
    "kind" in e &&
    "code" in e &&
    typeof (e as AppErrorPayload).kind === "string" &&
    typeof (e as AppErrorPayload).code === "string"
  );
}

export const readTextFile = (path: string, forcedEncoding?: string) =>
  invoke<FilePayload>("read_text_file", {
    path,
    forcedEncoding: forcedEncoding ?? null,
  });

export const writeTextFile = (req: WriteFileRequest) =>
  invoke<WriteResult>("write_text_file", { req });

export const fileMetadata = (path: string) =>
  invoke<FileStamp | null>("file_metadata", { path });

export const pathExists = (path: string) =>
  invoke<boolean>("path_exists", { path });

export const allowAssetPath = (dir: string) =>
  invoke<void>("allow_asset_path", { dir });

export interface DirEntryInfo {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
}

export const listDirectory = (path: string, showHidden = false) =>
  invoke<DirEntryInfo[]>("list_directory", { path, showHidden });

export interface SavedImage {
  relativePath: string;
  absolutePath: string;
  bytes: number;
}

export const saveImageBytes = (
  docPath: string | null,
  dataBase64: string,
  originalName?: string,
) =>
  invoke<SavedImage>("save_image_bytes", {
    docPath,
    dataBase64,
    originalName: originalName ?? null,
  });

export const copyImageToAssets = (docPath: string | null, sourcePath: string) =>
  invoke<SavedImage>("copy_image_to_assets", { docPath, sourcePath });

export const writeExportFile = (path: string, content: string) =>
  invoke<number>("write_export_file", { path, content });

export const startupFile = () => invoke<string | null>("startup_file");
