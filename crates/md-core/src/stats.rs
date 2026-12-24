use crate::model::Stats;

pub fn compute(source: &str) -> Stats {
    let mut chars = 0u32;
    let mut chars_no_spaces = 0u32;
    let mut latin_words = 0u32;
    let mut cjk = 0u32;
    let mut in_word = false;

    for ch in source.chars() {
        chars += 1;
        if !ch.is_whitespace() {
            chars_no_spaces += 1;
        }
        if is_cjk(ch) {
            cjk += 1;
            in_word = false;
        } else if ch.is_alphanumeric() {
            if !in_word {
                latin_words += 1;
                in_word = true;
            }
        } else {
            in_word = false;
        }
    }

    let words = latin_words + cjk;
    let reading_minutes = if words == 0 { 0 } else { (words + 299) / 300 };

    Stats {
        chars,
        chars_no_spaces,
        latin_words,
        cjk_chars: cjk,
        words,
        paragraphs: 0,
        reading_minutes,
    }
}

pub fn is_cjk(ch: char) -> bool {
    matches!(
        ch as u32,
        0x4E00..=0x9FFF        // CJK 统一表意文字
        | 0x3400..=0x4DBF      // 扩展 A
        | 0xF900..=0xFAFF      // 兼容表意文字
        | 0x20000..=0x2FA1F    // 扩展 B–F / 兼容补充
        | 0x3005..=0x3007      // 々〆〇
        | 0x3040..=0x30FF      // 假名
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mixed_counts() {
        let s = "中文 abc def, 汉字";
        let st = compute(s);
        assert_eq!(st.cjk_chars, 4);
        assert_eq!(st.latin_words, 2);
        assert_eq!(st.words, 6);
        assert_eq!(st.chars, s.chars().count() as u32);
        assert!(st.chars_no_spaces < st.chars);
    }

    #[test]
    fn empty() {
        let st = compute("");
        assert_eq!(st.words, 0);
        assert_eq!(st.reading_minutes, 0);
    }
}
