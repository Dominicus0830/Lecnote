// 퀴즈·진도 HTTP 핸들러: 목록/저장(MCP)/문항/삭제/풀이 기록/틀린 문항/과목 진도. 객관식 채점은 앱이, 단답은 사용자가 스스로

use crate::App;
use crate::cards::{Res, bad, ise, lecture_in, resolve_subject};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use lecnote_core::{NewQuestion, Progress, Question, QuizInfo, unix_now};
use serde::Deserialize;
use serde_json::{Value, json};

/// 한 퀴즈 최대 문항 수
const MAX_QUESTIONS: usize = 30;
const MAX_STEM: usize = 3000;
const LEVELS: [&str; 6] = ["기억", "이해", "적용", "분석", "평가", "창조"];

/// 문항 검사. 객관식 정답은 1부터 센 선지 번호. 돌려주는 값은 저장할 정답 문자열
pub fn validate(kind: &str, stem: &str, choices: &[String], answer: &Value, explanation: &str) -> Result<String, String> {
    if stem.trim().is_empty() || stem.chars().count() > MAX_STEM {
        return Err(format!("문제가 비었거나 {MAX_STEM}자를 넘습니다."));
    }
    if explanation.trim().is_empty() {
        return Err("해설이 필요합니다 (정답 이유, 주요 오답이 틀린 이유).".into());
    }
    let answer = match answer {
        Value::Number(n) => n.to_string(),
        Value::String(s) => s.trim().to_string(),
        _ => String::new(),
    };
    match kind {
        "mcq" => {
            if !(2..=5).contains(&choices.len()) || choices.iter().any(|c| c.trim().is_empty()) {
                return Err("객관식(mcq)은 비지 않은 선지 2~5개가 필요합니다.".into());
            }
            let mut seen: Vec<&str> = choices.iter().map(|c| c.trim()).collect();
            seen.sort();
            seen.dedup();
            if seen.len() != choices.len() {
                return Err("같은 선지가 두 번 있습니다.".into());
            }
            // 부분 지식으로 풀리는 선지 (연구 문서 C.2)
            if choices.iter().any(|c| c.contains("모두 맞") || c.contains("모두 틀") || c.contains("모두 옳") || c.contains("정답 없음")) {
                return Err("\"모두 맞다/틀리다\" 같은 선지는 쓰지 않습니다.".into());
            }
            match answer.parse::<usize>() {
                Ok(n) if (1..=choices.len()).contains(&n) => Ok(n.to_string()),
                _ => Err(format!("객관식 answer는 정답 선지 번호(1~{})입니다.", choices.len())),
            }
        }
        "short" if answer.is_empty() => Err("단답(short)은 모범 답안이 필요합니다.".into()),
        "short" => Ok(answer),
        _ => Err(format!("알 수 없는 kind입니다: {kind} (mcq 또는 short)")),
    }
}

#[derive(Deserialize)]
pub struct SubjectQ {
    subject: i64,
    /// 틀린 문항을 이 개념으로 좁힐 때
    concept: Option<String>,
}

pub async fn list(State(app): State<App>, Query(q): Query<SubjectQ>) -> Res<Json<Vec<QuizInfo>>> {
    app.store.lock().unwrap().quizzes(q.subject).map(Json).map_err(ise)
}

/// 과목 진도 (카드·퀴즈 합계, 7일 복습, 회차별, 약한 개념)
pub async fn progress(State(app): State<App>, Query(q): Query<SubjectQ>) -> Res<Json<Progress>> {
    app.store.lock().unwrap().progress(q.subject).map(Json).map_err(ise)
}

pub async fn wrong(State(app): State<App>, Query(q): Query<SubjectQ>) -> Res<Json<Vec<Question>>> {
    app.store.lock().unwrap().wrong_questions(q.subject, q.concept.as_deref()).map(Json).map_err(ise)
}

#[derive(Deserialize)]
pub struct QuestionIn {
    kind: String,
    level: Option<String>,
    stem: String,
    #[serde(default)]
    choices: Vec<String>,
    answer: Value,
    explanation: String,
    lecture_id: Option<i64>,
    slide_no: Option<i64>,
    concept: Option<String>,
}

#[derive(Deserialize)]
pub struct AddReq {
    subject_id: Option<i64>,
    subject: Option<String>,
    lecture_id: Option<i64>,
    title: String,
    #[serde(default)]
    author: String,
    questions: Vec<QuestionIn>,
}

pub async fn add(State(app): State<App>, Json(r): Json<AddReq>) -> Res<Json<Value>> {
    if r.questions.is_empty() || r.questions.len() > MAX_QUESTIONS {
        return Err(bad(format!("문항은 1~{MAX_QUESTIONS}개입니다.")));
    }
    if r.title.trim().is_empty() {
        return Err(bad("퀴즈 제목이 필요합니다."));
    }
    let author = if r.author == "claude" { "claude" } else { "user" };
    let mut s = app.store.lock().unwrap();
    let subject = resolve_subject(&s, r.subject_id, r.subject.as_deref())?;
    if let Some(l) = r.lecture_id
        && !lecture_in(&s, l, subject)?
    {
        return Err(bad(format!("회차 {l}는 이 과목 회차가 아닙니다.")));
    }
    let mut ok = Vec::new();
    let mut invalid = Vec::new();
    for (i, q) in r.questions.into_iter().enumerate() {
        let answer = match validate(&q.kind, &q.stem, &q.choices, &q.answer, &q.explanation) {
            Ok(a) => a,
            Err(e) => {
                invalid.push(json!({ "index": i, "reason": e }));
                continue;
            }
        };
        if let Some(l) = q.lecture_id
            && !lecture_in(&s, l, subject)?
        {
            invalid.push(json!({ "index": i, "reason": format!("회차 {l}는 이 과목 회차가 아닙니다.") }));
            continue;
        }
        let level = q.level.map(|l| l.trim().to_string()).filter(|l| LEVELS.contains(&l.as_str()));
        ok.push(NewQuestion {
            kind: q.kind,
            level,
            stem: q.stem,
            choices: q.choices.iter().map(|c| c.trim().to_string()).collect(),
            answer,
            explanation: q.explanation,
            lecture_id: q.lecture_id,
            slide_no: q.slide_no,
            concept: q.concept,
        });
    }
    if ok.is_empty() {
        return Err((StatusCode::BAD_REQUEST, json!({ "error": "저장할 수 있는 문항이 없습니다.", "invalid": invalid }).to_string()));
    }
    let id = s.add_quiz(subject, r.lecture_id, &r.title, author, &ok).map_err(ise)?;
    Ok(Json(json!({ "id": id, "saved": ok.len(), "invalid": invalid })))
}

pub async fn get(State(app): State<App>, Path(id): Path<i64>) -> Res<Json<Vec<Question>>> {
    let s = app.store.lock().unwrap();
    s.quiz_subject(id).map_err(ise)?.ok_or((StatusCode::NOT_FOUND, "퀴즈가 없습니다.".into()))?;
    s.questions(id).map(Json).map_err(ise)
}

pub async fn delete(State(app): State<App>, Path(id): Path<i64>) -> Res<Json<Value>> {
    app.store.lock().unwrap().delete_quiz(id).map_err(ise)?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct AttemptReq {
    correct: bool,
    #[serde(default)]
    response: String,
    /// 채점 바꾸기: 이 문항의 마지막 기록을 교체
    #[serde(default)]
    replace: bool,
}

pub async fn attempt(State(app): State<App>, Path(id): Path<i64>, Json(r): Json<AttemptReq>) -> Res<Json<Value>> {
    let response: String = r.response.chars().take(2000).collect();
    if app.store.lock().unwrap().add_attempt(id, r.correct, &response, r.replace, unix_now()).map_err(ise)? {
        Ok(Json(json!({ "ok": true })))
    } else {
        Err((StatusCode::NOT_FOUND, "문항이 없습니다.".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::validate;
    use serde_json::json;

    fn c(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn question_validation() {
        let four = c(&["2 3", "3 3", "3 6", "무한 루프"]);
        assert_eq!(validate("mcq", "출력은?", &four, &json!(2), "해설").unwrap(), "2");
        assert_eq!(validate("mcq", "출력은?", &four, &json!("4"), "해설").unwrap(), "4");
        assert!(validate("mcq", "출력은?", &four, &json!(0), "해설").is_err(), "번호는 1부터");
        assert!(validate("mcq", "출력은?", &four, &json!(5), "해설").is_err());
        assert!(validate("mcq", "출력은?", &c(&["a", "a"]), &json!(1), "해설").is_err(), "중복 선지");
        assert!(validate("mcq", "옳은 것은?", &c(&["a", "b", "모두 맞다"]), &json!(3), "해설").is_err());
        assert!(validate("mcq", "출력은?", &four, &json!(1), " ").is_err(), "해설 필수");
        assert_eq!(validate("short", "i의 값은?", &[], &json!(" 3 "), "해설").unwrap(), "3");
        assert!(validate("short", "i의 값은?", &[], &json!(""), "해설").is_err());
        assert!(validate("essay", "x", &[], &json!("y"), "해설").is_err());
    }
}
