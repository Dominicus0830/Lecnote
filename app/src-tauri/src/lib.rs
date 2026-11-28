// Tauri 셸: 웹뷰 대신 daemon을 부르는 명령과 SSE → 앱 이벤트 중계. 토큰은 웹뷰에 넘기지 않는다.

use lecnote_client::{Daemon, Method};
use serde_json::Value;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, State};

struct D(Daemon);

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

/// 작업 진행 SSE를 읽어 "job-event"로 웹뷰에 보낸다. 작업이 끝나면(job done/error) 멈춘다.
#[tauri::command]
async fn watch_job(app: AppHandle, d: State<'_, D>, job: i64) -> Result<(), String> {
    let mut r = d.0.request(Method::GET, &format!("/jobs/{job}/events"), None).await?;
    tauri::async_runtime::spawn(async move {
        // 청크 경계에서 한글 UTF-8이 잘릴 수 있어 바이트로 모아 줄 단위로 자른다
        let mut buf: Vec<u8> = Vec::new();
        while let Ok(Some(chunk)) = r.chunk().await {
            buf.extend_from_slice(&chunk);
            while let Some(i) = buf.iter().position(|&b| b == b'\n') {
                let line: Vec<u8> = buf.drain(..=i).collect();
                let line = String::from_utf8_lossy(&line);
                let Some(data) = line.trim_end().strip_prefix("data:") else { continue };
                let Ok(v) = serde_json::from_str::<Value>(data.trim()) else { continue };
                let end = v["stage"] == "job" && (v["state"] == "done" || v["state"] == "error");
                let _ = app.emit("job-event", &v);
                if end {
                    return;
                }
            }
        }
    });
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(D(Daemon::new(daemon_exe())))
        .invoke_handler(tauri::generate_handler![api, watch_job])
        .run(tauri::generate_context!())
        .expect("tauri 실행 실패");
}
