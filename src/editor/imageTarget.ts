/** 异步图片写入完成后，校验是否仍应插入到发起时的标签/文档。 */
export function canInsertImageNow(
  targetTabId: number,
  targetPath: string,
  activeTabId: number,
  activePath: string | null,
): boolean {
  return targetTabId === activeTabId && activePath === targetPath;
}
