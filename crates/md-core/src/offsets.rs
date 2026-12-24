/// UTF-8 字节偏移 → UTF-16 code unit 偏移的 O(log n) 映射。
///
/// pulldown-cmark 给出的是 UTF-8 字节范围；CodeMirror 用 UTF-16 索引。
/// 中文 1 字 = 3 字节 = 1 UTF-16 unit；emoji = 4 字节 = 2 units。
pub struct Utf16Map {
    /// (utf8 字节位置（某字符结束处）, 该位置之后的 utf8→utf16 修正量)
    points: Vec<(usize, i64)>,
    len_utf8: usize,
    len_utf16: usize,
}

impl Utf16Map {
    pub fn new(s: &str) -> Self {
        let mut points = Vec::new();
        let mut utf16 = 0usize;
        for (byte, ch) in s.char_indices() {
            let end = byte + ch.len_utf8();
            utf16 += ch.len_utf16();
            let delta = utf16 as i64 - end as i64;
            if delta != 0 {
                points.push((end, delta));
            }
        }
        Self {
            points,
            len_utf8: s.len(),
            len_utf16: utf16,
        }
    }

    /// 把 UTF-8 字节偏移映射为 UTF-16 偏移；越界自动截断。
    pub fn map(&self, byte: usize) -> u32 {
        let byte = byte.min(self.len_utf8);
        let idx = self.points.partition_point(|(b, _)| *b <= byte);
        let delta = if idx == 0 { 0 } else { self.points[idx - 1].1 };
        (byte as i64 + delta).max(0) as u32
    }

    pub fn len_utf16(&self) -> u32 {
        self.len_utf16 as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roundtrip(s: &str, cases: &[(&str, usize, usize)]) {
        let map = Utf16Map::new(s);
        for (needle, nth, expect_utf16) in cases {
            // 找到第 nth 次出现的 needle 的字节位置
            let mut pos = 0usize;
            for _ in 0..=*nth {
                pos = s[pos..].find(needle).expect("needle not found") + pos;
                if *nth > 0 {
                    pos += needle.len();
                }
            }
            assert_eq!(
                map.map(pos),
                *expect_utf16 as u32,
                "s={s:?} needle={needle:?} nth={nth} byte={pos}"
            );
        }
    }

    #[test]
    fn ascii_only() {
        let s = "hello world";
        let map = Utf16Map::new(s);
        assert_eq!(map.map(0), 0);
        assert_eq!(map.map(6), 6);
        assert_eq!(map.map(s.len()), 11);
        assert_eq!(map.len_utf16(), 11);
    }

    #[test]
    fn chinese() {
        let s = "中文abc中文";
        let map = Utf16Map::new(s);
        // 中 = 3 bytes, 1 utf16
        assert_eq!(map.map(3), 1);
        assert_eq!(map.map(6), 2);
        assert_eq!(map.map(9), 5); // 中文abc = 9 bytes, 5 utf16
        assert_eq!(map.map(s.len()), 7);
    }

    #[test]
    fn emoji() {
        let s = "😀a";
        let map = Utf16Map::new(s);
        assert_eq!(map.map(4), 2);
        assert_eq!(map.map(5), 3);
        assert_eq!(map.len_utf16(), 3);
    }

    #[test]
    fn mixed() {
        let s = "甲😀乙abc";
        let map = Utf16Map::new(s);
        assert_eq!(map.map(3), 1); // 甲
        assert_eq!(map.map(7), 3); // 甲😀 (3+4 bytes, 1+2 units)
        assert_eq!(map.map(10), 4); // +乙
        assert_eq!(map.map(s.len()), 7);
        let _ = roundtrip;
    }

    #[test]
    fn out_of_bounds_clamps() {
        let map = Utf16Map::new("ab");
        assert_eq!(map.map(999), 2);
    }
}
