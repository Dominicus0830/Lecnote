// 암기 카드 HTTP 핸들러: 목록/추가(앱·MCP)/고치기/삭제/복습 평가. 일정 계산은 core::fsrs (토큰 0)

use crate::App;
use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use lecnote_core::{Card, DbErrorCode, NewCard, OptionalExtension, Store, unix_now};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub type Res<T> = Result<T, (StatusCode, String)>;
pub fn ise(e: impl std::fmt::Display) -> (StatusCode, String) {
    (StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
}
pub fn bad(m: impl Into<String>) -> (StatusCode, String) {
    (StatusCode::BAD_REQUEST, m.into())
}

const MAX_FRONT: usize = 500;
const MAX_BACK: usize = 1000;
/// 한 번에 추가할 수 있는 카드 수 (Claude가 폭주해도 과목이 카드로 덮이지 않게)
const MAX_BATCH: usize = 50;

/// 카드 내용 검사. qa는 뒷면 필수, cloze는 앞면에 비지 않은 {{답}}이 하나 이상
pub fn validate(kind: &str, front: &str, back: &str) -> Result<(), String> {
    let (front, back) = (front.trim(), back.trim());
    if front.is_empty() {
        return Err("앞면이 비었습니다.".into());
    }
    if front.chars().count() > MAX_FRONT || back.chars().count() > MAX_BACK {
        return Err(format!("너무 깁니다. 앞면은 {MAX_FRONT}자, 답은 {MAX_BACK}자까지입니다."));
    }
    match kind {
        "qa" if back.is_empty() => Err("질문 · 답 카드(qa)는 답이 필요합니다.".into()),
        "qa" => Ok(()),
        "cloze" => {
            let blanks = front.split("{{").skip(1).filter(|p| p.split_once("}}").is_some_and(|(a, _)| !a.trim().is_empty())).count();
            match blanks {
                0 => Err("빈칸 카드(cloze)는 가릴 부분을 {{ }}로 감싸야 합니다.".into()),
                1 => Ok(()),
                // 카드 하나에 사실 하나 (연구 문서 C.4): 여러 빈칸은 여러 장으로
                _ => Err("빈칸은 카드마다 하나만 씁니다. 여러 개면 카드를 나누세요.".into()),
            }
        }
        _ => Err(format!("알 수 없는 kind입니다: {kind} (qa 또는 cloze)")),
    }
}

#[derive(Deserialize)]
pub struct ListQ {
    subject: i64,
    /// 1이면 오늘 복습할 카드만 + 버튼별 다음 간격
    #[serde(default)]
    due: u8,
}

#[derive(Serialize)]
pub struct CardOut {
    #[serde(flatten)]
    card: Card,
    /// 다시/어려움/알맞음/쉬움을 누르면 몇 초 뒤 다시 나오는지
    #[serde(skip_serializing_if = "Option::is_none")]
    preview: Option<[i64; 4]>,
}

pub async fn list(State(app): State<App>, Query(q): Query<ListQ>) -> Res<Json<Vec<CardOut>>> {
    let now = unix_now();
    let s = app.store.lock().unwrap();
    let cards = s.cards(q.subject, q.due == 1).map_err(ise)?;
    // 간격 미리보기는 복습 목록에만. 시험 범위 카드는 시험 전날까지로 당긴 간격
    let out = cards
        .into_iter()
        .map(|c| Ok(CardOut { preview: if q.due == 1 { Some(c.preview(now, s.exam_cap(c.lecture_id, now).map_err(ise)?)) } else { None }, card: c }))
        .collect::<Res<Vec<_>>>()?;
    Ok(Json(out))
}

/// 시험 범위 카드 전부 + 버튼별 다음 간격 (몰아 복습: 복습 시각과 상관없이)
pub async fn exam_cards(State(app): State<App>, Path(exam): Path<i64>) -> Res<Json<Vec<CardOut>>> {
    let now = unix_now();
    let s = app.store.lock().unwrap();
    let cards = s.exam_cards(exam).map_err(ise)?;
    let out = cards.into_iter().map(|c| Ok(CardOut { preview: Some(c.preview(now, s.exam_cap(c.lecture_id, now).map_err(ise)?)), card: c })).collect::<Res<Vec<_>>>()?;
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct CardIn {
    kind: String,
    front: String,
    #[serde(default)]
    back: String,
    lecture_id: Option<i64>,
    slide_no: Option<i64>,
    concept: Option<String>,
}

#[derive(Deserialize)]
pub struct AddReq {
    /// 과목 id 또는 이름 (MCP는 이름만 안다)
    subject_id: Option<i64>,
    subject: Option<String>,
    /// user | claude
    #[serde(default = "user")]
    author: String,
    cards: Vec<CardIn>,
}
fn user() -> String {
    "user".into()
}

/// 과목 id 또는 이름 → id (MCP는 이름만 안다)
pub fn resolve_subject(s: &Store, id: Option<i64>, name: Option<&str>) -> Res<i64> {
    match (id, name) {
        (Some(id), _) => s.subject_name(id).map_err(ise)?.map(|_| id),
        (None, Some(name)) => s.conn.query_row("SELECT id FROM subjects WHERE name = ?1", [name], |x| x.get(0)).optional().map_err(ise)?,
        _ => return Err(bad("subject_id 또는 subject가 필요합니다.")),
    }
    .ok_or((StatusCode::NOT_FOUND, "과목이 없습니다.".into()))
}

/// 회차가 그 과목 소속인지
pub fn lecture_in(s: &Store, lecture: i64, subject: i64) -> Res<bool> {
    let owner: Option<Option<i64>> = s.conn.query_row("SELECT subject_id FROM lectures WHERE id = ?1", [lecture], |x| x.get(0)).optional().map_err(ise)?;
    Ok(owner == Some(Some(subject)))
}

pub async fn add(State(app): State<App>, Json(r): Json<AddReq>) -> Res<Json<Value>> {
    if r.cards.is_empty() || r.cards.len() > MAX_BATCH {
        return Err(bad(format!("카드는 한 번에 1~{MAX_BATCH}장")));
    }
    let author = if r.author == "claude" { "claude" } else { "user" };
    let s = app.store.lock().unwrap();
    let subject = resolve_subject(&s, r.subject_id, r.subject.as_deref())?;
    let mut ok = Vec::new();
    let mut invalid = Vec::new();
    for (i, c) in r.cards.into_iter().enumerate() {
        if let Err(e) = validate(&c.kind, &c.front, &c.back) {
            invalid.push(json!({ "index": i, "reason": e }));
            continue;
        }
        if let Some(l) = c.lecture_id
            && !lecture_in(&s, l, subject)?
        {
            invalid.push(json!({ "index": i, "reason": format!("회차 {l}는 이 과목 회차가 아닙니다.") }));
            continue;
        }
        ok.push(NewCard { kind: c.kind, front: c.front, back: c.back, lecture_id: c.lecture_id, slide_no: c.slide_no.filter(|_| c.lecture_id.is_some()), concept: c.concept });
    }
    let ids = s.add_cards(subject, author, &ok).map_err(ise)?;
    Ok(Json(json!({ "added": ids.len(), "duplicate": ok.len() - ids.len(), "invalid": invalid, "ids": ids })))
}

#[derive(Deserialize)]
pub struct EditReq {
    front: String,
    #[serde(default)]
    back: String,
}

pub async fn edit(State(app): State<App>, Path(id): Path<i64>, Json(r): Json<EditReq>) -> Res<Json<Value>> {
    let s = app.store.lock().unwrap();
    let c = s.card(id).map_err(ise)?.ok_or((StatusCode::NOT_FOUND, "카드 없음".into()))?;
    validate(&c.kind, &r.front, &r.back).map_err(bad)?;
    s.edit_card(id, &r.front, &r.back).map_err(|e| match e.sqlite_error_code() {
        Some(DbErrorCode::ConstraintViolation) => (StatusCode::CONFLICT, "같은 앞면의 카드가 이미 있습니다.".into()),
        _ => ise(e),
    })?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn delete(State(app): State<App>, Path(id): Path<i64>) -> Res<Json<Value>> {
    app.store.lock().unwrap().delete_card(id).map_err(ise)?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct ReviewReq {
    rating: u8,
}

pub async fn review(State(app): State<App>, Path(id): Path<i64>, Json(r): Json<ReviewReq>) -> Res<Json<Value>> {
    if !(1..=4).contains(&r.rating) {
        return Err(bad("rating은 1~4"));
    }
    let due = app.store.lock().unwrap().review_card(id, r.rating, unix_now()).map_err(ise)?.ok_or((StatusCode::NOT_FOUND, "카드 없음".into()))?;
    Ok(Json(json!({ "due": due })))
}

/// 마지막 평가 되돌리기 (복습 화면에서 잘못 누른 평가)
pub async fn undo(State(app): State<App>, Path(id): Path<i64>) -> Res<Json<Value>> {
    if app.store.lock().unwrap().undo_review(id).map_err(ise)? {
        Ok(Json(json!({ "ok": true })))
    } else {
        Err((StatusCode::CONFLICT, "되돌릴 평가가 없습니다.".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::validate;

    #[test]
    fn card_validation() {
        assert!(validate("qa", "포인터란?", "주소를 담는 변수").is_ok());
        assert!(validate("qa", "포인터란?", " ").is_err());
        assert!(validate("cloze", "{{cin}}은 표준 입력 스트림", "").is_ok());
        assert!(validate("cloze", "빈칸 없음", "").is_err());
        assert!(validate("cloze", "{{ }} 빈 빈칸", "").is_err());
        assert!(validate("cloze", "닫힘 없음 {{cin", "").is_err());
        assert!(validate("cloze", "{{cin}}은 입력, {{cout}}은 출력", "").is_err(), "빈칸은 하나만");
        assert!(validate("mcq", "x", "y").is_err());
        assert!(validate("qa", &"가".repeat(501), "y").is_err());
    }
}
