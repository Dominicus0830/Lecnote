// Tauri 셸: 웹뷰 대신 daemon을 부르는 명령과 SSE → 앱 이벤트 중계. 토큰은 웹뷰에 넘기지 않는다.

use lecnote_client::{Daemon, Method};
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Manager, State, ipc::Channel};

struct D(Daemon);

/// 중계 중인 SSE 읽기 작업 (채널 id → 작업). 화면이 구독을 끊으면 unwatch로 멈춘다.
#[derive(Default)]
struct Watches(Mutex<HashMap<u32, tauri::async_runtime::JoinHandle<()>>>);

/// 개발 중엔 LECNOTE_DAEMON으로 지정, 설치본은 앱과 같은 폴더
fn daemon_exe() -> PathBuf {
    std::env::var_os("LECNOTE_DAEMON")
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::current_exe().unwrap_or_default().with_file_name("lecnote-daemon.exe"))
}

/// daemon HTTP 호출을 대신한다. 응답 본문은 문자열 그대로 (JSON 해석은 프런트).
#[tauri::command]
async fn api(d: State<'_, D>, method: String, path: String, body: Option<Value>) -> Result<String, String> {
    let m = Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
    d.0.request(m, &path, body).await?.text().await.map_err(|e| e.to_string())
}

/// daemon SSE를 읽어 이 호출 전용 채널로 웹뷰에 보낸다. `stop(이벤트)`가 true면, 또는 화면이 unwatch하면 멈춘다.
/// 앱 전역 이벤트를 쓰면 화면을 나갔다 들어올 때 이전 구독의 이벤트가 새 구독과 섞이므로 호출마다 채널을 받는다.
async fn relay(d: &Daemon, w: &Watches, path: &str, ch: Channel<Value>, stop: fn(&Value) -> bool) -> Result<(), String> {
    let mut r = d.request(Method::GET, path, None).await?;
    let id = ch.id();
    let h = tauri::async_runtime::spawn(async move {
        // 청크 경계에서 한글 UTF-8이 잘릴 수 있어 바이트로 모아 줄 단위로 자른다
        let mut buf: Vec<u8> = Vec::new();
        while let Ok(Some(chunk)) = r.chunk().await {
            buf.extend_from_slice(&chunk);
            while let Some(i) = buf.iter().position(|&b| b == b'\n') {
                let line: Vec<u8> = buf.drain(..=i).collect();
                let line = String::from_utf8_lossy(&line);
                let Some(data) = line.trim_end().strip_prefix("data:") else { continue };
                let Ok(v) = serde_json::from_str::<Value>(data.trim()) else { continue };
                let end = stop(&v);
                if ch.send(v).is_err() || end {
                    return;
                }
            }
        }
    });
    let mut m = w.0.lock().unwrap();
    m.retain(|_, h| !h.inner().is_finished());
    m.insert(id, h);
    Ok(())
}

/// 화면이 구독을 끊을 때 (대화 화면을 나감 등). 이미 끝난 작업이면 아무 일 없음
#[tauri::command]
fn unwatch(w: State<'_, Watches>, id: u32) {
    if let Some(h) = w.0.lock().unwrap().remove(&id) {
        h.abort();
    }
}

/// 작업 진행 이벤트. 작업이 끝나면(job done/error) 멈춘다.
#[tauri::command]
async fn watch_job(d: State<'_, D>, w: State<'_, Watches>, job: i64, on_event: Channel<Value>) -> Result<(), String> {
    relay(&d.0, &w, &format!("/jobs/{job}/events"), on_event, |v| v["stage"] == "job" && (v["state"] == "done" || v["state"] == "error")).await
}

/// 학습 대화 이벤트. 대화 화면을 닫을 때까지 계속.
#[tauri::command]
async fn watch_chat(d: State<'_, D>, w: State<'_, Watches>, chat: i64, on_event: Channel<Value>) -> Result<(), String> {
    relay(&d.0, &w, &format!("/chats/{chat}/events"), on_event, |_| false).await
}

/// 웹뷰의 <img>/<video>는 헤더를 못 붙이므로 `http://lecnote.localhost/<daemon 경로>`를 여기서 받아 토큰을 붙여 전달한다.
/// 영상은 Range로 받는다. 끝이 열린 Range("bytes=N-")나 Range 없는 영상 요청은 4MB로 잘라 메모리에 파일 전체를 올리지 않는다.
async fn proxy(d: &Daemon, req: tauri::http::Request<Vec<u8>>) -> Result<tauri::http::Response<Vec<u8>>, String> {
    const CHUNK: u64 = 4 << 20;
    let path = req.uri().path_and_query().map_or("/", |p| p.as_str()).to_string();
    let range = match req.headers().get("range").and_then(|v| v.to_str().ok()) {
        Some(r) => match r.strip_prefix("bytes=").and_then(|x| x.strip_suffix('-')).and_then(|n| n.parse::<u64>().ok()) {
            Some(n) => Some(format!("bytes={n}-{}", n + CHUNK - 1)),
            None => Some(r.to_string()),
        },
        None if path.ends_with("/media") => Some(format!("bytes=0-{}", CHUNK - 1)),
        None => None,
    };
    let (base, tok) = d.ensure().await?;
    let mut rq = d.http.get(format!("{base}{path}")).bearer_auth(tok);
    if let Some(r) = range {
        rq = rq.header("range", r);
    }
    let r = rq.send().await.map_err(|e| e.to_string())?;
    let mut out = tauri::http::Response::builder().status(r.status().as_u16());
    for h in ["content-type", "content-range", "accept-ranges", "content-length"] {
        if let Some(v) = r.headers().get(h) {
            out = out.header(h, v.as_bytes());
        }
    }
    let body = r.bytes().await.map_err(|e| e.to_string())?;
    out.body(body.to_vec()).map_err(|e| e.to_string())
}

/// 노트 내보내기: 사용자가 저장 창에서 고른 경로에 HTML을 쓴다. .html/.htm만 (다른 파일을 덮어쓰지 못하게)
#[tauri::command]
fn save_html(path: std::path::PathBuf, html: String) -> Result<(), String> {
    let ok = path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm"));
    if !ok {
        return Err("HTML 파일(.html)로만 저장할 수 있습니다".into());
    }
    std::fs::write(&path, html).map_err(|e| format!("저장하지 못했습니다: {e}"))
}

/// 앱 창이 앱 화면 밖으로 이동하지 못하게 한다 (Claude 답·노트 속 링크, 도식 링크 등 어떤 경로든).
/// 배포판은 http://tauri.localhost, 개발 중에는 Vite(localhost:1420)만 허용
fn same_app(url: &tauri::Url) -> bool {
    let host = url.host_str();
    host == Some("tauri.localhost") || url.scheme() == "tauri" || (cfg!(dev) && host == Some("localhost") && url.port() == Some(1420))
}

fn nav_guard<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("nav-guard")
        .on_navigation(|_, url| {
            let ok = same_app(url);
            if !ok {
                eprintln!("[app] 앱 밖으로 이동 막음: {url}");
            }
            ok
        })
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(nav_guard())
        .plugin(tauri_plugin_dialog::init())
        .manage(D(Daemon::new(daemon_exe())))
        .manage(Watches::default())
        .register_asynchronous_uri_scheme_protocol("lecnote", |ctx, req, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                let res = proxy(&app.state::<D>().0, req).await.unwrap_or_else(|e| {
                    tauri::http::Response::builder().status(502).body(e.into_bytes()).expect("502 응답")
                });
                responder.respond(res);
            });
        })
        .invoke_handler(tauri::generate_handler![api, watch_job, watch_chat, unwatch, save_html])
        .run(tauri::generate_context!())
        .expect("tauri 실행 실패");
}

#[cfg(test)]
mod tests {
    use super::same_app;

    #[test]
    fn only_app_pages_are_navigable() {
        let ok = |s: &str| same_app(&tauri::Url::parse(s).unwrap());
        assert!(ok("http://tauri.localhost/"));
        assert!(ok("http://tauri.localhost/index.html#x"));
        assert!(!ok("https://evil.example/"));
        assert!(!ok("http://lecnote.localhost/lectures/1/media"), "daemon 프록시로 창을 옮기지 않는다");
        assert!(!ok("http://localhost:8080/"));
        assert!(!ok("file:///C:/Windows/"));
    }
}
