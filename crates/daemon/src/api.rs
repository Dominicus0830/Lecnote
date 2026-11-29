// MCP 서버와 UI가 쓰는 조회/교정/용어집 HTTP 핸들러. 응답은 토큰을 아끼는 압축 텍스트 위주 (PROMPT 13.4)

use crate::App;
use axum::{
    Json,
    body::Body,
    extract::{Path, Query, State},
    http::{StatusCode, header},
    response::Response,
};
use lecnote_core::{LectureInfo, SlideView, SubjectInfo, correct, home};
use lecnote_stt::{Segment, Word};
use serde::Deserialize;
use serde_json::{Value, json};

type Res<T> = Result<T, (StatusCode, String)>;
fn ise(e: impl std::fmt::Display) -> (StatusCode, String) {
    (StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
}

/// get_slides 한 번에 최대 장수 (PROMPT 4.1)
const MAX_SLIDES: i64 = 5;
/// 저신뢰 기준 (PROMPT 3.4, 설정화는 나중에)
const LOW_P: f32 = 0.5;

fn mmss(s: f64) -> String {
    format!("{:02}:{:02}", s as i64 / 60, s as i64 % 60)
}

/// 슬라이드 발화를 단어로 이어 붙인 텍스트. `marked`면 저신뢰 단어를 ⟦단어|p⟧로.
/// 교정은 marked=false 텍스트 위에 적용되므로 둘은 표시만 다르고 글자는 같다.
fn utter_text(v: &SlideView, marked: bool) -> String {
    v.utterances
        .iter()
        .map(|u| {
            let words: Vec<Word> = serde_json::from_str(&u.words_json).unwrap_or_default();
            if words.is_empty() {
                return u.raw.clone();
            }
            let seg = Segment { start_ms: 0, end_ms: 0, text: String::new(), words };
            if marked { seg.marked(LOW_P) } else { seg.marked(-1.0) }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// 슬라이드 제목 1줄: 교정 때 Claude가 준 제목 > PDF 텍스트에서 단어 2개 이상인 첫 줄
fn title_of(v: &SlideView) -> String {
    if let Some(t) = v.corrected.as_ref().and_then(|c| c.title.clone()) {
        return t;
    }
    v.text
        .as_deref()
        .and_then(|t| t.lines().map(str::trim).find(|l| l.split_whitespace().count() >= 2 && !l.contains("UNIVERSITY")))
        .unwrap_or("")
        .chars()
        .take(60)
        .collect()
}

pub async fn lectures(State(app): State<App>) -> Res<Json<Vec<LectureInfo>>> {
    app.store.lock().unwrap().list_lectures().map(Json).map_err(ise)
}

pub async fn outline(State(app): State<App>, Path(id): Path<i64>) -> Res<String> {
    let v = app.store.lock().unwrap().slides(id, 1, i64::MAX / 2).map_err(ise)?;
    if v.is_empty() {
        return Err((StatusCode::NOT_FOUND, "슬라이드 없음 (처리 전이거나 음성 전용 강의: 구간 모드는 M13)".into()));
    }
    let mut out = format!("unit=slide has_image=yes 총 {}장 교정 {}장\n", v.len(), v.iter().filter(|s| s.corrected.is_some()).count());
    for s in &v {
        out += &format!(
            "#{} [{}-{}] {}{}\n",
            s.no,
            mmss(s.start_s),
            mmss(s.end_s),
            if s.corrected.is_some() { "✓ " } else { "" },
            title_of(s)
        );
    }
    Ok(out)
}

#[derive(Deserialize)]
pub struct Range {
    from: i64,
    to: Option<i64>,
}

pub async fn slides(State(app): State<App>, Path(id): Path<i64>, Query(r): Query<Range>) -> Res<String> {
    let to = r.to.unwrap_or(r.from).min(r.from + MAX_SLIDES - 1);
    let v = app.store.lock().unwrap().slides(id, r.from, to).map_err(ise)?;
    if v.is_empty() {
        return Err((StatusCode::NOT_FOUND, format!("슬라이드 #{}-#{} 없음", r.from, to)));
    }
    let mut out = String::new();
    for s in &v {
        // 13.3: 처음 3개 강의는 전부 full. skip/light는 M14 평가 후에 켠다.
        out += &format!("#{} [{}-{}] review=full", s.no, mmss(s.start_s), mmss(s.end_s));
        if let Some((pdf, p)) = &s.page {
            out += &format!(" pdf={pdf} p.{p}");
        }
        out += "\n";
        if let Some(t) = &s.text {
            let flat = t.split_whitespace().collect::<Vec<_>>().join(" ");
            out += &format!("슬라이드: {}\n", flat.chars().take(1500).collect::<String>());
        }
        out += &format!("원문: {}\n", utter_text(s, true));
        if let Some(c) = &s.corrected {
            out += &format!("교정본(v{}, edits는 이 글 기준): {}\n", c.version, c.text);
        }
        out += "\n";
    }
    if v.len() as i64 == MAX_SLIDES && r.to.is_some_and(|t| t > to) {
        out += &format!("(한 번에 최대 {MAX_SLIDES}장. 다음은 from={})\n", to + 1);
    }
    Ok(out)
}

/// 리더 화면 한 번에: 슬라이드마다 시각, 제목, 교정본(요약 포함), 발화(시각 + 단어 확률), 원문 텍스트
pub async fn reader(State(app): State<App>, Path(id): Path<i64>) -> Res<Json<Value>> {
    let s = app.store.lock().unwrap();
    let (media, title, kind) = s.lecture_media(id).map_err(ise)?.ok_or((StatusCode::NOT_FOUND, "회차 없음".into()))?;
    let mut v = s.slides(id, 1, i64::MAX / 2).map_err(ise)?;
    // ponytail: 슬라이드 없는 회차(음성 전용)는 전사문 전체를 한 구간으로. 구간 나누기는 M13
    if v.is_empty() {
        let utterances = s.segments(id).map_err(ise)?;
        if let Some(end) = utterances.last().map(|u| u.end_ms as f64 / 1000.0) {
            v.push(SlideView { no: 1, start_s: 0.0, end_s: end, image: None, page: None, text: None, utterances, corrected: None });
        }
    }
    let digests = s.digests(id).map_err(ise)?;
    drop(s);
    let slides: Vec<Value> = v
        .iter()
        .map(|sl| {
            let utts: Vec<Value> = sl
                .utterances
                .iter()
                .map(|u| {
                    let words: Vec<Word> = serde_json::from_str(&u.words_json).unwrap_or_default();
                    json!({ "start_ms": u.start_ms, "end_ms": u.end_ms, "text": u.raw, "words": words })
                })
                .collect();
            json!({
                "no": sl.no, "start_s": sl.start_s, "end_s": sl.end_s, "title": title_of(sl),
                "image": sl.image.is_some(),
                "page": sl.page.as_ref().map(|(pdf, p)| json!({ "pdf": std::path::Path::new(pdf).file_name().map(|f| f.to_string_lossy()), "page": p })),
                "raw": utter_text(sl, false), "corrected": sl.corrected, "utterances": utts, "digest": digests.get(&sl.no),
            })
        })
        .collect();
    let has_media = std::path::Path::new(&media).is_file();
    Ok(Json(json!({ "id": id, "title": title, "kind": kind, "has_media": has_media, "slides": slides })))
}

/// 회차 영상/음성 파일. Range 요청을 받아 리더에서 아무 시점으로나 이동할 수 있다.
pub async fn media(State(app): State<App>, Path(id): Path<i64>, req: axum::extract::Request) -> Res<Response> {
    use tower::ServiceExt;
    let (path, ..) = app.store.lock().unwrap().lecture_media(id).map_err(ise)?.ok_or((StatusCode::NOT_FOUND, "회차 없음".into()))?;
    let r = tower_http::services::ServeFile::new(path).oneshot(req).await.map_err(ise)?;
    Ok(r.map(Body::new))
}

pub async fn slide_image(State(app): State<App>, Path((id, no)): Path<(i64, i64)>) -> Res<Response> {
    let v = app.store.lock().unwrap().slides(id, no, no).map_err(ise)?;
    let path = v.first().and_then(|s| s.image.clone()).ok_or((StatusCode::NOT_FOUND, "이미지 없음".into()))?;
    let bytes = tokio::fs::read(&path).await.map_err(ise)?;
    Ok(Response::builder().header(header::CONTENT_TYPE, "image/webp").body(Body::from(bytes)).unwrap())
}

#[derive(Deserialize)]
pub struct CorrectionReq {
    edits: Vec<correct::Edit>,
    summary: Option<String>,
    title: Option<String>,
    notes: Option<String>,
    #[serde(default = "claude")]
    author: String,
}
fn claude() -> String {
    "claude".into()
}

/// 바뀐 부분(edits)만 받아 서버에서 적용 → 새 버전 저장. 원문은 그대로.
pub async fn save_correction(State(app): State<App>, Path((id, no)): Path<(i64, i64)>, Json(req): Json<CorrectionReq>) -> Res<Json<Value>> {
    let s = app.store.lock().unwrap();
    let v = s.slides(id, no, no).map_err(ise)?;
    let slide = v.first().ok_or((StatusCode::NOT_FOUND, format!("슬라이드 #{no} 없음")))?;
    let base = slide.corrected.as_ref().map_or_else(|| utter_text(slide, false), |c| c.text.clone());
    let r = correct::apply_edits(&base, &req.edits);
    let changed = r.applied > 0 || req.title.is_some() || req.summary.is_some() || req.notes.is_some();
    let version = if changed {
        Some(
            s.add_correction(
                id,
                no,
                &req.author,
                &r.text,
                &serde_json::to_string(&req.edits).map_err(ise)?,
                req.summary.as_deref(),
                req.title.as_deref(),
                req.notes.as_deref(),
            )
            .map_err(ise)?,
        )
    } else {
        None
    };
    Ok(Json(json!({ "version": version, "applied": r.applied, "failed": r.failed, "numeric_changes": r.numeric_changes })))
}

#[derive(Deserialize)]
pub struct Paths {
    paths: Vec<std::path::PathBuf>,
}

/// 파일 역할 추정 (PROMPT 11.4). PDF는 쪽 수와 첫 쪽 방향을 본다. 틀리면 UI에서 사용자가 고친다.
pub fn classify(path: &std::path::Path, pdf: Option<(usize, f32, f32)>) -> &'static str {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("").to_lowercase();
    let has = |ws: &[&str]| ws.iter().any(|w| name.contains(w));
    match ext.as_str() {
        "mp4" | "mkv" | "webm" | "mov" => return "video",
        "mp3" | "m4a" | "wav" | "aac" | "ogg" | "flac" => return "audio",
        "png" | "jpg" | "jpeg" | "heic" | "webp" => return "notes",
        "c" | "cpp" | "h" | "hpp" | "py" | "rs" | "java" | "js" | "ts" | "md" | "txt" => return "code",
        _ => {}
    }
    if has(&["기출", "중간", "기말", "exam"]) {
        return "exam";
    }
    if has(&["과제", "hw", "assignment"]) {
        return "assignment";
    }
    match (ext.as_str(), pdf) {
        ("pptx" | "ppt", _) => "slides",
        ("pdf", Some((_, w, h))) if w > h => "slides",
        ("pdf", Some((n, _, _))) if n >= 50 => "textbook",
        _ => "other",
    }
}

/// 드롭된 파일들의 역할 추정 + 크기. 영상/음성이 아니면 처리 전에 사용자가 확인한다.
pub async fn classify_files(Json(p): Json<Paths>) -> Res<Json<Value>> {
    let out = tokio::task::spawn_blocking(move || {
        p.paths
            .iter()
            .map(|path| {
                let meta = std::fs::metadata(path).ok().filter(|m| m.is_file());
                let size = meta.as_ref().map_or(0, |m| m.len());
                let is_pdf = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf"));
                let info = if is_pdf && crate::pipeline::ensure_pdfium().is_ok() { lecnote_pdf::info(path).ok() } else { None };
                json!({ "path": path, "role": classify(path, info), "size": size, "pages": info.map(|i| i.0), "exists": meta.is_some() })
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(ise)?;
    Ok(Json(json!(out)))
}

pub async fn subjects(State(app): State<App>) -> Res<Json<Vec<SubjectInfo>>> {
    app.store.lock().unwrap().list_subjects().map(Json).map_err(ise)
}

#[derive(Deserialize)]
pub struct Name {
    name: String,
}

/// 앞뒤 공백 제거, 비었거나 경로 문자가 있으면 거절 (이름이 용어집 파일 이름이 된다)
fn subject_name(n: &str) -> Res<String> {
    let n = n.trim();
    glossary_path(n)?;
    Ok(n.to_string())
}

fn conflict(e: lecnote_core::DbError, name: &str) -> (StatusCode, String) {
    match e {
        lecnote_core::DbError::SqliteFailure(f, _) if f.code == lecnote_core::DbErrorCode::ConstraintViolation => {
            (StatusCode::CONFLICT, format!("이미 있는 과목입니다 ({name})"))
        }
        e => ise(e),
    }
}

pub async fn add_subject(State(app): State<App>, Json(b): Json<Name>) -> Res<Json<Value>> {
    let name = subject_name(&b.name)?;
    let s = app.store.lock().unwrap();
    s.conn.execute("INSERT INTO subjects (name) VALUES (?1)", [&name]).map_err(|e| conflict(e, &name))?;
    Ok(Json(json!({ "id": s.conn.last_insert_rowid(), "name": name })))
}

/// 이름을 바꾸면 용어집 파일도 같이 옮긴다
pub async fn rename_subject(State(app): State<App>, Path(id): Path<i64>, Json(b): Json<Name>) -> Res<Json<Value>> {
    let name = subject_name(&b.name)?;
    let s = app.store.lock().unwrap();
    let old = s.subject_name(id).map_err(ise)?.ok_or((StatusCode::NOT_FOUND, "과목 없음".into()))?;
    if old == name {
        return Ok(Json(json!({ "id": id, "name": name })));
    }
    s.rename_subject(id, &name).map_err(|e| conflict(e, &name))?;
    if let (Ok(from), Ok(to)) = (glossary_path(&old), glossary_path(&name))
        && from.is_file()
        && !to.exists()
    {
        std::fs::rename(from, to).map_err(ise)?;
    }
    Ok(Json(json!({ "id": id, "name": name })))
}

#[derive(Deserialize)]
pub struct DigestReq {
    body: String,
}

/// 슬라이드 정리본 저장 (MCP save_digest). 있는 슬라이드만, 본문 4000자까지
pub async fn save_digest(State(app): State<App>, Path((id, no)): Path<(i64, i64)>, Json(r): Json<DigestReq>) -> Res<Json<Value>> {
    let body = r.body.trim();
    if body.is_empty() || body.chars().count() > 4000 {
        return Err((StatusCode::BAD_REQUEST, "정리본이 비었거나 4000자를 넘습니다.".into()));
    }
    let s = app.store.lock().unwrap();
    s.lecture_media(id).map_err(ise)?.ok_or((StatusCode::NOT_FOUND, "회차가 없습니다.".into()))?;
    let slides = s.slides(id, 1, i64::MAX / 2).map_err(ise)?.len() as i64;
    // 슬라이드 없는 회차는 전사 전체가 1번 한 구간 (reader와 같게)
    if no < 1 || no > slides.max(1) {
        return Err((StatusCode::BAD_REQUEST, format!("슬라이드 번호는 1~{}입니다.", slides.max(1))));
    }
    s.set_digest(id, no, body).map_err(ise)?;
    Ok(Json(json!({ "ok": true, "slide": no })))
}

#[derive(Deserialize)]
pub struct Limits {
    new_per_day: Option<i64>,
    reviews_per_day: Option<i64>,
}

/// 하루 새 카드·복습 한도 (null = 제한 없음)
pub async fn set_limits(State(app): State<App>, Path(id): Path<i64>, Json(b): Json<Limits>) -> Res<Json<Value>> {
    for n in [b.new_per_day, b.reviews_per_day].into_iter().flatten() {
        if !(0..=9999).contains(&n) {
            return Err((StatusCode::BAD_REQUEST, "한도는 0~9999장입니다.".into()));
        }
    }
    let s = app.store.lock().unwrap();
    s.subject_name(id).map_err(ise)?.ok_or((StatusCode::NOT_FOUND, "과목이 없습니다.".into()))?;
    s.set_limits(id, b.new_per_day, b.reviews_per_day).map_err(ise)?;
    Ok(Json(json!({ "ok": true })))
}

/// 과목만 지운다. 회차는 "과목 없음"으로, 용어집 파일은 남긴다 (같은 이름으로 다시 만들면 이어 쓴다).
pub async fn delete_subject(State(app): State<App>, Path(id): Path<i64>) -> Res<Json<Value>> {
    app.store.lock().unwrap().delete_subject(id).map_err(ise)?;
    // 과목 자료 사본도 지운다 (기록은 DB에서 함께 지워짐)
    let _ = std::fs::remove_dir_all(crate::materials::dir(id));
    Ok(Json(json!({ "id": id })))
}

/// 과목 이름이 파일 경로가 되므로 경로 문자를 막는다.
fn glossary_path(subject: &str) -> Res<std::path::PathBuf> {
    if subject.is_empty() || subject.contains(['/', '\\', ':']) || subject.contains("..") {
        return Err((StatusCode::BAD_REQUEST, "과목 이름에 경로 문자 불가".into()));
    }
    Ok(home().join("glossary").join(format!("{subject}.txt")))
}

pub async fn get_glossary(Path(subject): Path<String>) -> Res<String> {
    let p = glossary_path(&subject)?;
    Ok(std::fs::read_to_string(p).unwrap_or_default())
}

#[derive(Deserialize)]
pub struct Terms {
    terms: Vec<String>,
}

/// Claude가 찾은 용어 추가. `용어  # claude`로 표시해서 UI가 구분한다 (PROMPT 5.2 ⑤).
pub async fn add_glossary(Path(subject): Path<String>, Json(t): Json<Terms>) -> Res<Json<Value>> {
    let p = glossary_path(&subject)?;
    let cur = std::fs::read_to_string(&p).unwrap_or_default();
    let new = new_terms(&cur, &t.terms);
    std::fs::create_dir_all(p.parent().unwrap()).map_err(ise)?;
    let mut text = cur.clone();
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    for n in &new {
        text += &format!("{n}  # claude\n");
    }
    std::fs::write(&p, text).map_err(ise)?;
    Ok(Json(json!({ "added": new.len(), "skipped": t.terms.len() - new.len() })))
}

/// 파일에 없는 용어만, 요청 안의 중복도 한 번만. `insert`가 false면 이미 본 용어.
fn new_terms<'a>(cur: &'a str, terms: &'a [String]) -> Vec<&'a str> {
    let mut have: std::collections::HashSet<&str> = cur.lines().map(|l| l.split(" #").next().unwrap_or("").trim()).collect();
    terms.iter().map(|s| s.trim()).filter(|s| !s.is_empty() && !s.starts_with('#') && have.insert(s)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_rules() {
        use std::path::Path;
        assert_eq!(classify(Path::new("a/Lecture_05.MP4"), None), "video");
        assert_eq!(classify(Path::new("rec.m4a"), None), "audio");
        assert_eq!(classify(Path::new("LectureNote_05.pdf"), Some((24, 720.0, 540.0))), "slides");
        assert_eq!(classify(Path::new("cpp-book.pdf"), Some((766, 612.0, 792.0))), "textbook");
        assert_eq!(classify(Path::new("2025 기출.pdf"), Some((8, 612.0, 792.0))), "exam");
        assert_eq!(classify(Path::new("과제2.hwpx"), None), "assignment");
        assert_eq!(classify(Path::new("memo.pdf"), Some((3, 612.0, 792.0))), "other");
        assert_eq!(classify(Path::new("판서.jpg"), None), "notes");
    }

    #[test]
    fn new_terms_dedupes_file_and_request() {
        let req: Vec<String> = ["cin", "dividend", "dividend", " ", "#x", "cout"].map(String::from).to_vec();
        assert_eq!(new_terms("cin  # claude\n", &req), vec!["dividend", "cout"]);
    }
}
