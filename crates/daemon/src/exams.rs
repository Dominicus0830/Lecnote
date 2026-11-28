// 시험(중간·기말·퀴즈) HTTP 핸들러: 목록/추가/고치기/삭제, 범위 문항. 범위 카드는 cards.rs(복습 버튼 간격과 같이)

use crate::App;
use crate::cards::{Res, bad, ise, lecture_in};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use lecnote_core::{CalEvent, Exam, Question, Store};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
pub struct SubjectQ {
    subject: i64,
}

#[derive(Deserialize)]
pub struct ExamIn {
    subject_id: Option<i64>,
    name: String,
    /// YYYY-MM-DD
    date: Option<String>,
    #[serde(default)]
    lectures: Vec<i64>,
}

/// 이름 1~40자, 날짜 형식, 범위 회차가 그 과목 소속인지
fn validate(s: &Store, subject: i64, e: &ExamIn) -> Res<()> {
    let n = e.name.trim().chars().count();
    if n == 0 || n > 40 {
        return Err(bad("시험 이름은 1~40자입니다."));
    }
    if let Some(d) = e.date.as_deref().filter(|d| !d.is_empty()) {
        let ok = d.len() == 10 && d.as_bytes()[4] == b'-' && d.as_bytes()[7] == b'-' && d.replace('-', "").chars().all(|c| c.is_ascii_digit());
        if !ok {
            return Err(bad("날짜는 YYYY-MM-DD 형식입니다."));
        }
    }
    for l in &e.lectures {
        if !lecture_in(s, *l, subject)? {
            return Err(bad(format!("회차 {l}는 이 과목 회차가 아닙니다.")));
        }
    }
    Ok(())
}

pub async fn list(State(app): State<App>, Query(q): Query<SubjectQ>) -> Res<Json<Vec<Exam>>> {
    app.store.lock().unwrap().exams(Some(q.subject), None).map(Json).map_err(ise)
}

pub async fn add(State(app): State<App>, Json(e): Json<ExamIn>) -> Res<Json<Value>> {
    let subject = e.subject_id.ok_or(bad("subject_id가 필요합니다."))?;
    let s = app.store.lock().unwrap();
    s.subject_name(subject).map_err(ise)?.ok_or((StatusCode::NOT_FOUND, "과목이 없습니다.".into()))?;
    validate(&s, subject, &e)?;
    let id = s.add_exam(subject, &e.name, e.date.as_deref().filter(|d| !d.is_empty()), &e.lectures).map_err(ise)?;
    Ok(Json(json!({ "id": id })))
}

pub async fn update(State(app): State<App>, Path(id): Path<i64>, Json(e): Json<ExamIn>) -> Res<Json<Value>> {
    let s = app.store.lock().unwrap();
    let cur = s.exams(None, Some(id)).map_err(ise)?.pop().ok_or((StatusCode::NOT_FOUND, "시험이 없습니다.".into()))?;
    validate(&s, cur.subject_id, &e)?;
    s.update_exam(id, &e.name, e.date.as_deref().filter(|d| !d.is_empty()), &e.lectures).map_err(ise)?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn delete(State(app): State<App>, Path(id): Path<i64>) -> Res<Json<Value>> {
    app.store.lock().unwrap().delete_exam(id).map_err(ise)?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn questions(State(app): State<App>, Path(id): Path<i64>) -> Res<Json<Vec<Question>>> {
    app.store.lock().unwrap().exam_questions(id).map(Json).map_err(ise)
}

/// 캘린더·대시보드: 전 과목 시험 날짜·Canvas 과제 마감·Canvas 일정 (시각 순). 범위 거르기는 앱이 한다(몇 백 개 수준)
pub async fn calendar(State(app): State<App>) -> Res<Json<Vec<CalEvent>>> {
    Ok(Json(app.store.lock().unwrap().calendar().map_err(ise)?))
}
