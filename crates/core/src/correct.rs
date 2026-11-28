// Claude가 보낸 "바뀐 부분만"(edits)을 원문에 적용하고 숫자가 바뀐 곳을 경고한다 (PROMPT 3.4, 13.4)

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Edit {
    /// 원문에서 대략 몇 번째 글자 근처인지 (같은 구절이 여러 번 나올 때 고르는 힌트)
    #[serde(default)]
    pub at: Option<usize>,
    pub from: String,
    pub to: String,
    /// 없거나 null이어도 된다 (MCP 클라이언트가 None을 null로 보낸다)
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Default, Serialize, PartialEq)]
pub struct Applied {
    pub text: String,
    pub applied: usize,
    /// 찾지 못한 edit의 from
    pub failed: Vec<String>,
    /// 숫자가 달라진 edit "from → to"
    pub numeric_changes: Vec<String>,
}

/// 저신뢰 표시 `⟦단어|0.32⟧`를 지운다. Claude가 get_slides 출력에서 그대로 복사해 보내도 찾을 수 있게.
pub fn unmark(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('⟦') {
        out.push_str(&rest[..i]);
        let after = &rest[i + '⟦'.len_utf8()..];
        match after.find('⟧') {
            Some(j) => {
                let inner = &after[..j];
                out.push_str(inner.rsplit_once('|').map_or(inner, |(w, _)| w)); // "단어|0.32" → "단어"
                rest = &after[j + '⟧'.len_utf8()..];
            }
            None => {
                out.push_str(after);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

fn digits(s: &str) -> String {
    s.chars().filter(char::is_ascii_digit).collect()
}

/// 각 edit의 from을 찾아 to로 바꾼다. 여러 군데 있으면 `at`에 가장 가까운 곳 (없으면 첫 번째).
/// 앞 edit이 길이를 바꾸면 뒤 `at`이 조금 어긋나지만 "가장 가까운 곳"이라 대부분 그대로 맞는다.
pub fn apply_edits(text: &str, edits: &[Edit]) -> Applied {
    let mut cur = text.to_string();
    let mut r = Applied::default();
    for e in edits {
        let from = unmark(&e.from);
        if from.is_empty() {
            r.failed.push(e.from.clone());
            continue;
        }
        // 바이트 위치 후보 → 글자 위치로 바꿔 at과 비교
        let best = cur
            .match_indices(from.as_str())
            .map(|(b, _)| b)
            .min_by_key(|&b| e.at.map_or(0, |at| cur[..b].chars().count().abs_diff(at)));
        match best {
            Some(b) => {
                cur.replace_range(b..b + from.len(), &e.to);
                r.applied += 1;
                if digits(&from) != digits(&e.to) {
                    r.numeric_changes.push(format!("{from} → {}", e.to));
                }
            }
            None => r.failed.push(e.from.clone()),
        }
    }
    r.text = cur;
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ed(at: Option<usize>, from: &str, to: &str) -> Edit {
        Edit { at, from: from.into(), to: to.into(), reason: None }
    }

    #[test]
    fn null_reason_accepted() {
        let e: Edit = serde_json::from_str(r#"{"from":"a","to":"b","reason":null}"#).unwrap();
        assert_eq!(e.reason, None);
        let e: Edit = serde_json::from_str(r#"{"from":"a","to":"b"}"#).unwrap();
        assert_eq!(e.reason, None);
    }

    #[test]
    fn unmark_strips_low_conf_markers() {
        assert_eq!(unmark("cin으로 ⟦divided|0.32⟧랑"), "cin으로 divided랑");
        assert_eq!(unmark("a|b"), "a|b");
    }

    #[test]
    fn picks_occurrence_nearest_at() {
        let t = "분모 분모 분모";
        let r = apply_edits(t, &[ed(Some(6), "분모", "분자")]);
        assert_eq!(r.text, "분모 분모 분자");
        assert_eq!(r.applied, 1);
    }

    #[test]
    fn reports_missing_and_numeric() {
        let r = apply_edits("32 나누기 8", &[ed(None, "없는말", "x"), ed(None, "8", "4")]);
        assert_eq!(r.failed, vec!["없는말"]);
        assert_eq!(r.numeric_changes, vec!["8 → 4"]);
        assert_eq!(r.text, "32 나누기 4");
    }

    #[test]
    fn marked_from_still_matches() {
        let r = apply_edits("cin으로 divided랑", &[ed(None, "⟦divided|0.32⟧", "dividend")]);
        assert_eq!(r.text, "cin으로 dividend랑");
    }
}
