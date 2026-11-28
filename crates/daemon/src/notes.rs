// 학습 노트 HTTP 핸들러: 목록/조회/저장(MCP)/삭제. 요약(summary), Mermaid 개념도(map), 시험·과목 학습 자료(guide)

use crate::App;
use crate::cards::{Res, bad, ise, lecture_in, resolve_subject};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use lecnote_core::Note;
use serde::Deserialize;
use serde_json::{Value, json};

const MAX_TITLE: usize = 100;
const MAX_BODY: usize = 100_000;

/// 노트 검사. 개념도는 mermaid 블록이 있어야 하고, 설정을 바꾸는 init 지시문은 받지 않는다(securityLevel 우회 방지)
pub fn validate(kind: &str, title: &str, body: &str) -> Result<(), String> {
    if title.trim().is_empty() || title.chars().count() > MAX_TITLE {
        return Err(format!("제목이 비었거나 {MAX_TITLE}자를 넘습니다."));
    }
    if body.trim().is_empty() || body.chars().count() > MAX_BODY {
        return Err(format!("본문이 비었거나 {MAX_BODY}자를 넘습니다."));
    }
    if body.contains("%%{") {
        return Err("Mermaid 설정 지시문(%%{ … }%%)은 쓸 수 없습니다.".into());
    }
    // 앱 창을 외부로 보내는 링크(click), 외부 요청이 될 수 있는 스타일 구문은 받지 않는다 (앱 렌더러도 같은 줄을 뺀다)
    let bad = body
        .lines()
        .map(str::trim_start)
        .find(|l| ["click ", "style ", "classDef ", "linkStyle "].iter().any(|k| l.starts_with(k)));
    if let Some(l) = bad {
        return Err(format!("Mermaid의 click·style·classDef·linkStyle 줄은 쓸 수 없습니다: {}", l.chars().take(40).collect::<String>()));
    }
    if body.contains("```mermaid\n---") {
        return Err("Mermaid 머리말(---) 설정은 쓸 수 없습니다.".into());
    }
    match kind {
        "summary" | "guide" => Ok(()),
        "map" if body.contains("```mermaid") => Ok(()),
        "map" => Err("개념도(map)는 ```mermaid 블록이 필요합니다.".into()),
        _ => Err(format!("알 수 없는 kind입니다: {kind} (summary, map, guide)")),
    }
}

#[derive(Deserialize)]
pub struct SubjectQ {
    subject: i64,
}

pub async fn list(State(app): State<App>, Query(q): Query<SubjectQ>) -> Res<Json<Vec<Note>>> {
    app.store.lock().unwrap().notes(q.subject).map(Json).map_err(ise)
}

pub async fn get(State(app): State<App>, Path(id): Path<i64>) -> Res<Json<Note>> {
    app.store.lock().unwrap().note(id).map_err(ise)?.map(Json).ok_or((StatusCode::NOT_FOUND, "노트가 없습니다.".into()))
}

#[derive(Deserialize)]
pub struct AddReq {
    subject_id: Option<i64>,
    subject: Option<String>,
    lecture_id: Option<i64>,
    kind: String,
    title: String,
    body: String,
    #[serde(default)]
    author: String,
    /// 시험 대비 학습 자료면 그 시험
    exam_id: Option<i64>,
}

pub async fn add(State(app): State<App>, Json(r): Json<AddReq>) -> Res<Json<Value>> {
    validate(&r.kind, &r.title, &r.body).map_err(bad)?;
    let author = if r.author == "claude" { "claude" } else { "user" };
    let s = app.store.lock().unwrap();
    let subject = resolve_subject(&s, r.subject_id, r.subject.as_deref())?;
    if let Some(l) = r.lecture_id
        && !lecture_in(&s, l, subject)?
    {
        return Err(bad(format!("회차 {l}는 이 과목 회차가 아닙니다.")));
    }
    if let Some(e) = r.exam_id {
        let ok = s.exams(Some(subject), Some(e)).map_err(ise)?.len() == 1;
        if !ok {
            return Err(bad(format!("시험 {e}는 이 과목 시험이 아닙니다.")));
        }
    }
    let id = s.add_note(subject, r.lecture_id, &r.kind, &r.title, &r.body, author).map_err(ise)?;
    s.set_note_exam(id, r.exam_id).map_err(ise)?;
    Ok(Json(json!({ "id": id })))
}

pub async fn delete(State(app): State<App>, Path(id): Path<i64>) -> Res<Json<Value>> {
    app.store.lock().unwrap().delete_note(id).map_err(ise)?;
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::validate;

    #[test]
    fn note_validation() {
        assert!(validate("summary", "요약", "## 제어문").is_ok());
        assert!(validate("map", "개념도", "```mermaid\ngraph LR\nA-->B\n```").is_ok());
        assert!(validate("map", "개념도", "A → B").is_err(), "개념도는 mermaid 블록 필수");
        assert!(validate("map", "개념도", "```mermaid\n%%{init: {\"securityLevel\": \"loose\"}}%%\ngraph LR\n```").is_err());
        assert!(validate("map", "개념도", "```mermaid\ngraph LR\nA-->B\n  click A href \"https://x\"\n```").is_err(), "링크 금지");
        assert!(validate("map", "개념도", "```mermaid\ngraph LR\nA-->B\nstyle A fill:url(https://x)\n```").is_err());
        assert!(validate("map", "개념도", "```mermaid\n---\nconfig: {}\n---\ngraph LR\n```").is_err());
        assert!(validate("summary", " ", "x").is_err());
        assert!(validate("essay", "t", "x").is_err());
    }
}
