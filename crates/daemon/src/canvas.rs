// Canvas(학교 e-campus) 연동: 토큰(자격 증명 관리자)·연결 상태·수강 과목·과목 동기화(공지·과제/퀴즈·파일·강의계획서)·파일 받기. 모두 GET(읽기 전용)

use crate::App;
use crate::cards::{Res, bad, ise};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use lecnote_core::{Announcement, CanvasItem, home};
use serde::Deserialize;
use serde_json::{Value, json};

const KEY_SERVICE: &str = "lecnote";
const KEY_USER: &str = "canvas-token";
/// 학교 e-campus 기본 주소 (설정에서 바꿀 수 있다)
pub const DEFAULT_BASE: &str = "https://khcanvas.khu.ac.kr";
/// 한 번에 받을 수 있는 파일 크기 (200MB)
const MAX_FILE: u64 = 200 * 1024 * 1024;

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEY_SERVICE, KEY_USER).map_err(|e| format!("자격 증명 관리자를 열 수 없습니다: {e}"))
}

/// 저장된 토큰. 없으면 None (토큰 값은 이 모듈 밖으로 내보내지 않는다)
fn token() -> Option<String> {
    entry().ok()?.get_password().ok()
}

/// canvas.json: 주소·사용자 이름 (비밀 아님)
fn settings_path() -> std::path::PathBuf {
    home().join("canvas.json")
}
fn settings() -> Value {
    std::fs::read(settings_path()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(json!({}))
}
fn base() -> String {
    settings()["base"].as_str().unwrap_or(DEFAULT_BASE).trim_end_matches('/').to_string()
}

/// https://호스트 만 허용 (경로·쿼리·다른 스킴 금지): 토큰이 엉뚱한 곳으로 가지 않게
pub fn normalize_base(s: &str) -> Result<String, String> {
    let s = s.trim().trim_end_matches('/');
    let rest = s.strip_prefix("https://").ok_or("Canvas 주소는 https:// 로 시작해야 합니다.")?;
    if rest.is_empty() || rest.contains(['/', '?', '#', '@', ' ']) {
        return Err("Canvas 주소는 https://호스트 형식입니다 (예: https://khcanvas.khu.ac.kr).".into());
    }
    Ok(s.to_string())
}

/// 같은 출처(스킴+호스트)인지: 다음 페이지 링크가 다른 호스트를 가리키면 토큰을 붙여 따라가지 않는다
pub fn same_origin(url: &str, base: &str) -> bool {
    url == base || url.starts_with(&format!("{base}/"))
}

/// Link 헤더에서 rel="next" 주소
pub fn next_link(link: &str) -> Option<String> {
    link.split(',').find(|p| p.contains("rel=\"next\"")).and_then(|p| Some(p[p.find('<')? + 1..p.find('>')?].to_string()))
}

/// 공지·강의계획서 HTML → 읽을 글자 (태그 제거, 줄바꿈 유지, 흔한 엔티티)
pub fn html_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut tag = String::new();
    let mut in_tag = false;
    for c in html.chars() {
        match (in_tag, c) {
            (false, '<') => {
                in_tag = true;
                tag.clear();
            }
            (true, '>') => {
                in_tag = false;
                let t = tag.trim_start_matches('/').split([' ', '/']).next().unwrap_or("").to_ascii_lowercase();
                if matches!(t.as_str(), "br" | "p" | "div" | "li" | "tr" | "h1" | "h2" | "h3" | "h4") {
                    out.push('\n');
                }
                if t == "li" && !tag.starts_with('/') {
                    out.push_str("- ");
                }
            }
            (true, _) => tag.push(c),
            (false, _) => out.push(c),
        }
    }
    let out = out.replace("&nbsp;", " ").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&amp;", "&");
    out.lines().map(|l| l.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n")
}

fn http() -> reqwest::Client {
    reqwest::Client::builder().timeout(std::time::Duration::from_secs(30)).build().unwrap_or_default()
}

/// Canvas GET (페이지를 끝까지 따라감, 같은 출처만). 401이면 토큰 문제
async fn get_all(path: &str) -> Result<Vec<Value>, String> {
    let tok = token().ok_or("Canvas에 연결되어 있지 않습니다.")?;
    let base = base();
    let mut url = format!("{base}{path}");
    let mut out = Vec::new();
    for _ in 0..50 {
        let r = http().get(&url).bearer_auth(&tok).send().await.map_err(|e| format!("Canvas 요청 실패: {e}"))?;
        match r.status().as_u16() {
            200 => {}
            // Canvas는 학생 권한으로 막힌 항목(파일 목록 등)에도 401을 준다. 본문으로 토큰 문제와 구분
            401 => {
                let challenge = r.headers().contains_key("www-authenticate");
                return Err(unauthorized(challenge, &r.text().await.unwrap_or_default()).into());
            }
            403 => return Err("이 항목은 학생 권한으로 볼 수 없습니다.".into()),
            404 => return Err("Canvas에서 찾을 수 없습니다.".into()),
            429 => return Err("Canvas 요청이 너무 많습니다. 잠시 뒤 다시 하세요.".into()),
            s => return Err(format!("Canvas 오류 {s}")),
        }
        let next = r.headers().get("link").and_then(|v| v.to_str().ok()).and_then(next_link);
        match r.json::<Value>().await.map_err(|e| e.to_string())? {
            Value::Array(a) => out.extend(a),
            v => {
                out.push(v);
                break;
            }
        }
        match next {
            Some(n) if same_origin(&n, &base) => url = n,
            _ => break,
        }
    }
    Ok(out)
}

/// 토큰이 틀리면 WWW-Authenticate 헤더나 "Invalid access token"이 온다. 그 밖의 401은 권한 없음
/// (본문은 계정 언어로 번역되어 "권한이 없음"처럼 올 수 있어 문구로 권한을 가리지 않는다)
fn unauthorized(challenge: bool, body: &str) -> &'static str {
    if challenge || body.to_ascii_lowercase().contains("token") {
        "Canvas 토큰이 맞지 않거나 만료되었습니다. 다시 연결하세요."
    } else {
        "이 항목은 학생 권한으로 볼 수 없습니다."
    }
}

pub async fn status() -> Res<Json<Value>> {
    let s = settings();
    Ok(Json(json!({ "connected": token().is_some(), "base": base(), "user": s["user"], "default_base": DEFAULT_BASE })))
}

#[derive(Deserialize)]
pub struct ConnectReq {
    base: String,
    token: String,
}

/// 토큰 확인(users/self) 뒤 자격 증명 관리자에 저장. 응답·로그에 토큰을 넣지 않는다
pub async fn connect(Json(r): Json<ConnectReq>) -> Res<Json<Value>> {
    let base = normalize_base(&r.base).map_err(bad)?;
    let tok = r.token.trim();
    if tok.len() < 20 || tok.contains(char::is_whitespace) {
        return Err(bad("토큰 형식이 아닙니다. Canvas 프로필 → 설정 → 새 액세스 토큰에서 만든 값을 붙여 넣으세요."));
    }
    let resp = http().get(format!("{base}/api/v1/users/self")).bearer_auth(tok).send().await.map_err(|e| bad(format!("Canvas에 연결하지 못했습니다: {e}")))?;
    if resp.status().as_u16() == 401 {
        return Err(bad("토큰이 맞지 않습니다."));
    }
    if !resp.status().is_success() {
        return Err(bad(format!("Canvas 오류 {}", resp.status())));
    }
    let me: Value = resp.json().await.map_err(ise)?;
    entry().map_err(ise)?.set_password(tok).map_err(|e| ise(format!("토큰을 저장하지 못했습니다: {e}")))?;
    let user = me["short_name"].as_str().or(me["name"].as_str()).unwrap_or("").to_string();
    std::fs::write(settings_path(), json!({ "base": base, "user": user }).to_string()).map_err(ise)?;
    Ok(Json(json!({ "ok": true, "user": user })))
}

/// 연결 해제: 자격 증명 관리자에서 토큰 삭제 (Canvas 쪽 토큰 폐기는 사용자가 프로필에서)
pub async fn disconnect() -> Res<Json<Value>> {
    if let Ok(e) = entry() {
        let _ = e.delete_credential();
    }
    let _ = std::fs::remove_file(settings_path());
    Ok(Json(json!({ "ok": true })))
}

/// 수강 중인 과목 (학기 포함)
pub async fn courses() -> Res<Json<Value>> {
    let v = get_all("/api/v1/courses?enrollment_state=active&include[]=term&per_page=50").await.map_err(bad)?;
    let list: Vec<Value> = v
        .iter()
        .filter(|c| c["name"].is_string())
        .map(|c| json!({ "id": c["id"], "name": c["name"], "term": c["term"]["name"], "code": c["course_code"] }))
        .collect();
    Ok(Json(json!(list)))
}

#[derive(Deserialize)]
pub struct ImportReq {
    courses: Vec<ImportCourse>,
}
#[derive(Deserialize)]
pub struct ImportCourse {
    id: i64,
    name: String,
}

/// Canvas 과목 → lecnote 과목 (같은 이름이 있으면 그 과목에 연결)
pub async fn import(State(app): State<App>, Json(r): Json<ImportReq>) -> Res<Json<Value>> {
    let s = app.store.lock().unwrap();
    let mut ids = Vec::new();
    for c in r.courses {
        let name: String = c.name.chars().filter(|ch| !matches!(ch, '/' | '\\' | ':')).collect::<String>().trim().chars().take(60).collect();
        if name.is_empty() {
            continue;
        }
        let id = s.ensure_subject(&name).map_err(ise)?;
        s.set_canvas_course(id, Some(c.id)).map_err(ise)?;
        ids.push(id);
    }
    Ok(Json(json!({ "subjects": ids })))
}

#[derive(Deserialize)]
pub struct LinkReq {
    course_id: Option<i64>,
}

pub async fn link(State(app): State<App>, Path(id): Path<i64>, Json(r): Json<LinkReq>) -> Res<Json<Value>> {
    let s = app.store.lock().unwrap();
    s.subject_name(id).map_err(ise)?.ok_or((StatusCode::NOT_FOUND, "과목이 없습니다.".into()))?;
    s.set_canvas_course(id, r.course_id).map_err(ise)?;
    Ok(Json(json!({ "ok": true })))
}

fn course_of(app: &App, subject: i64) -> Res<i64> {
    let s = app.store.lock().unwrap();
    let v: Option<i64> = s.conn.query_row("SELECT canvas_course FROM subjects WHERE id = ?1", [subject], |r| r.get(0)).map_err(ise)?;
    v.ok_or(bad("이 과목은 Canvas 과목과 연결되어 있지 않습니다."))
}

/// 과목 동기화: 공지(전체)·과제/퀴즈·파일·일정(캘린더 이벤트)·강의계획서. 종류별로 따로 실패할 수 있다(학생 권한)
pub async fn sync(State(app): State<App>, Path(id): Path<i64>) -> Res<Json<Value>> {
    let course = course_of(&app, id)?;
    let since = "2000-01-01";
    let mut result = serde_json::Map::new();
    let jobs: [(&str, String); 4] = [
        ("announcement", format!("/api/v1/announcements?context_codes[]=course_{course}&start_date={since}&per_page=50")),
        ("assignment", format!("/api/v1/courses/{course}/assignments?per_page=50&order_by=due_at")),
        ("file", format!("/api/v1/courses/{course}/files?per_page=50&sort=updated_at&order=desc")),
        // all_events=true: 날짜 범위 없이 과목 일정 전부 (과제 마감은 assignment에서)
        ("event", format!("/api/v1/calendar_events?context_codes[]=course_{course}&type=event&all_events=true&per_page=50")),
    ];
    for (kind, path) in jobs {
        let items = match get_all(&path).await {
            Ok(v) => v.iter().filter_map(|x| to_item(kind, x)).collect::<Vec<_>>(),
            Err(e) => {
                result.insert(kind.into(), json!({ "error": e }));
                continue;
            }
        };
        let n = items.len();
        app.store.lock().unwrap().replace_canvas_items(id, kind, &items).map_err(ise)?;
        result.insert(kind.into(), json!({ "count": n }));
    }
    // 강의계획서는 과목 정보의 syllabus_body (없으면 건너뜀)
    match get_all(&format!("/api/v1/courses/{course}?include[]=syllabus_body")).await {
        Ok(v) => {
            let body = v.first().and_then(|c| c["syllabus_body"].as_str()).map(html_text).unwrap_or_default();
            let items = if body.is_empty() {
                vec![]
            } else {
                vec![CanvasItem { kind: "syllabus".into(), canvas_id: course, title: "강의계획서".into(), body, at: None, due_at: None, url: None, size: None, local_path: None }]
            };
            app.store.lock().unwrap().replace_canvas_items(id, "syllabus", &items).map_err(ise)?;
            result.insert("syllabus".into(), json!({ "count": items.len() }));
        }
        Err(e) => {
            result.insert("syllabus".into(), json!({ "error": e }));
        }
    }
    Ok(Json(Value::Object(result)))
}

fn to_item(kind: &str, x: &Value) -> Option<CanvasItem> {
    let id = x["id"].as_i64()?;
    let s = |k: &str| x[k].as_str().map(str::to_string);
    Some(match kind {
        "announcement" => CanvasItem {
            kind: kind.into(),
            canvas_id: id,
            title: s("title")?,
            body: html_text(x["message"].as_str().unwrap_or("")),
            at: s("posted_at"),
            due_at: None,
            url: None,
            size: None,
            local_path: None,
        },
        "assignment" => CanvasItem {
            kind: kind.into(),
            canvas_id: id,
            title: s("name")?,
            body: html_text(x["description"].as_str().unwrap_or("")),
            at: s("updated_at"),
            due_at: s("due_at"),
            url: None,
            size: None,
            local_path: None,
        },
        "file" => CanvasItem {
            kind: kind.into(),
            canvas_id: id,
            title: s("display_name").or(s("filename"))?,
            body: String::new(),
            at: s("updated_at"),
            due_at: None,
            url: s("url"),
            size: x["size"].as_i64(),
            local_path: None,
        },
        "event" => CanvasItem {
            kind: kind.into(),
            canvas_id: id,
            title: s("title")?,
            body: html_text(x["description"].as_str().unwrap_or("")),
            at: s("start_at"),
            due_at: None,
            url: None,
            size: None,
            local_path: None,
        },
        _ => return None,
    })
}

#[derive(Deserialize)]
pub struct RecentQ {
    limit: Option<i64>,
}

/// 대시보드: 전 과목 최근 공지 (기본 8개, 최대 50)
pub async fn recent(State(app): State<App>, Query(q): Query<RecentQ>) -> Res<Json<Vec<Announcement>>> {
    Ok(Json(app.store.lock().unwrap().recent_announcements(q.limit.unwrap_or(8).clamp(1, 50)).map_err(ise)?))
}

#[derive(Deserialize)]
pub struct ItemsQ {
    kind: Option<String>,
}

pub async fn items(State(app): State<App>, Path(id): Path<i64>, Query(q): Query<ItemsQ>) -> Res<Json<Vec<CanvasItem>>> {
    app.store.lock().unwrap().canvas_items(id, q.kind.as_deref()).map(Json).map_err(ise)
}

/// 파일 받기 → <home>/canvas/<과목>/<이름>. 받은 경로를 돌려준다 (회차 추가에서 PDF로 쓸 수 있게)
pub async fn download(State(app): State<App>, Path((id, file)): Path<(i64, i64)>) -> Res<Json<Value>> {
    let course = course_of(&app, id)?;
    let item = app
        .store
        .lock()
        .unwrap()
        .canvas_items(id, Some("file"))
        .map_err(ise)?
        .into_iter()
        .find(|i| i.canvas_id == file)
        .ok_or((StatusCode::NOT_FOUND, "파일이 없습니다. 다시 동기화하세요.".into()))?;
    if item.size.unwrap_or(0) as u64 > MAX_FILE {
        return Err(bad("200MB가 넘는 파일은 브라우저로 받으세요."));
    }
    let url = item.url.clone().ok_or(bad("받을 주소가 없습니다."))?;
    let base = base();
    // 같은 Canvas 주소면 토큰을 붙이고, 다른 곳(파일 저장소)이면 붙이지 않는다. reqwest는 다른 호스트로 넘어가면 인증 헤더를 뺀다
    let mut rq = http().get(&url);
    if same_origin(&url, &base) {
        rq = rq.bearer_auth(token().ok_or(bad("Canvas에 연결되어 있지 않습니다."))?);
    }
    let r = rq.send().await.map_err(|e| bad(format!("받지 못했습니다: {e}")))?;
    if !r.status().is_success() {
        return Err(bad(format!("받지 못했습니다 (Canvas {}).", r.status())));
    }
    let bytes = r.bytes().await.map_err(ise)?;
    let name: String = item.title.chars().map(|c| if matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') { ' ' } else { c }).collect();
    let dir = home().join("canvas").join(course.to_string());
    std::fs::create_dir_all(&dir).map_err(ise)?;
    let path = dir.join(name.trim());
    std::fs::write(&path, &bytes).map_err(ise)?;
    let p = path.to_string_lossy().to_string();
    app.store.lock().unwrap().set_canvas_file_path(id, file, &p).map_err(ise)?;
    Ok(Json(json!({ "path": p })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_must_be_https_host() {
        assert_eq!(normalize_base(" https://khcanvas.khu.ac.kr/ ").unwrap(), "https://khcanvas.khu.ac.kr");
        assert!(normalize_base("http://khcanvas.khu.ac.kr").is_err());
        assert!(normalize_base("https://evil.com/?x=").is_err());
        assert!(normalize_base("https://user@evil.com").is_err());
    }

    #[test]
    fn token_only_follows_same_origin() {
        let b = "https://khcanvas.khu.ac.kr";
        assert!(same_origin("https://khcanvas.khu.ac.kr/api/v1/courses?page=2", b));
        assert!(!same_origin("https://khcanvas.khu.ac.kr.evil.com/api", b));
        assert!(!same_origin("https://evil.com/api", b));
        let link = r#"<https://khcanvas.khu.ac.kr/api/v1/courses?page=1>; rel="current",<https://khcanvas.khu.ac.kr/api/v1/courses?page=2>; rel="next""#;
        assert_eq!(next_link(link).as_deref(), Some("https://khcanvas.khu.ac.kr/api/v1/courses?page=2"));
        assert_eq!(next_link(r#"<https://x/a?page=1>; rel="current""#), None);
    }

    #[test]
    fn unauthorized_tells_permission_from_token() {
        let perm = "이 항목은 학생 권한으로 볼 수 없습니다.";
        assert_eq!(unauthorized(false, r#"{"status":"권한이 없음","errors":[{"message":"사용자에게 이 동작을 수행할 권한이 없음"}]}"#), perm);
        assert_eq!(unauthorized(false, r#"{"status":"unauthorized","errors":[{"message":"user not authorized to perform that action"}]}"#), perm);
        assert!(unauthorized(false, r#"{"errors":[{"message":"Invalid access token."}]}"#).contains("토큰"));
        assert!(unauthorized(true, "").contains("토큰"));
    }

    #[test]
    fn html_becomes_readable_text() {
        let h = "<p>중간고사 범위: <b>1~7주차</b></p><ul><li>시험일 10/23</li><li>장소&nbsp;404호</li></ul>";
        assert_eq!(html_text(h), "중간고사 범위: 1~7주차\n- 시험일 10/23\n- 장소 404호");
    }
}
