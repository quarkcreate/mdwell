/**
 * 点击行尾兜底：点击落在某行右侧空白（x 超过该行最后一个字符右边缘），
 * 但 CM 把光标放到了另一行时，应当收回到被点击行的行尾。
 */
export function shouldSnapToLineEnd(
  selectionEmpty: boolean,
  cursorLine: number,
  clickedLine: number,
  x: number,
  lineEndRight: number | null,
): boolean {
  return (
    selectionEmpty &&
    lineEndRight != null &&
    cursorLine !== clickedLine &&
    x > lineEndRight
  );
}
