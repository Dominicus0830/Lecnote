// 음성 인식 모델(ggml-large-v3.bin, 3.1GB) 상태·받기. 설치 파일에 넣을 수 없어 앱 첫 실행 때 Hugging Face에서 받는다 (끊기면 이어 받기)
use crate::cards::Res;
use axum::Json;
use lecnote_core::home;
use serde_json::{Value, json};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

/// whisper.cpp 공식 변환본. 주소는 고정(사용자 입력 없음)
const URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3.bin";
const FILE: &str = "ggml-large-v3.bin";
/// 받은 파일 검증: 정확한 크기 (내용이 다르면 크기도 다르다고 보지는 않지만, 끊긴 파일은 걸러낸다)
pub const SIZE: u64 = 3_095_033_483;

#[derive(Default, Clone)]
struct Dl {
    running: bool,
    got: u64,
    error: Option<String>,
}
static DL: Mutex<Dl> = Mutex::new(Dl { running: false, got: 0, error: None });

pub fn path() -> PathBuf {
    home().join("models").join(FILE)
}

fn ready() -> bool {
    std::fs::metadata(path()).is_ok_and(|m| m.len() == SIZE)
}

pub async fn status() -> Res<Json<Value>> {
    let d = DL.lock().unwrap().clone();
    Ok(Json(json!({ "ready": ready(), "path": path(), "total": SIZE, "got": d.got, "running": d.running, "error": d.error })))
}

/// 받기 시작 (이미 받는 중이거나 있으면 그대로). 진행은 status로 본다
pub async fn download() -> Res<Json<Value>> {
    // 잠금을 쥔 채 await하면 핸들러 Future가 Send가 아니게 되므로 먼저 정하고 푼다
    let start = {
        let mut d = DL.lock().unwrap();
        let start = !d.running && !ready();
        if start {
            *d = Dl { running: true, got: 0, error: None };
        }
        start
    };
    if !start {
        return status().await;
    }
    tokio::spawn(async {
        let r = fetch().await;
        let mut d = DL.lock().unwrap();
        d.running = false;
        d.error = r.err();
    });
    status().await
}

async fn fetch() -> Result<(), String> {
    let dest = path();
    let part = dest.with_extension("bin.part");
    std::fs::create_dir_all(dest.parent().unwrap()).map_err(|e| e.to_string())?;
    // 끊긴 곳부터 이어 받는다
    let have = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    let client = reqwest::Client::builder().connect_timeout(std::time::Duration::from_secs(30)).build().map_err(|e| e.to_string())?;
    let mut req = client.get(URL);
    if have > 0 && have < SIZE {
        req = req.header("Range", format!("bytes={have}-"));
    }
    let mut res = req.send().await.map_err(|e| format!("모델 받기 실패: {e}"))?;
    let resumed = res.status() == reqwest::StatusCode::PARTIAL_CONTENT;
    if !res.status().is_success() {
        return Err(format!("모델 받기 실패: HTTP {}", res.status()));
    }
    let mut f = std::fs::OpenOptions::new().create(true).append(resumed).write(true).truncate(!resumed).open(&part).map_err(|e| e.to_string())?;
    let mut got = if resumed { have } else { 0 };
    DL.lock().unwrap().got = got;
    while let Some(c) = res.chunk().await.map_err(|e| format!("모델 받기가 끊겼습니다. 다시 누르면 이어 받습니다. ({e})"))? {
        f.write_all(&c).map_err(|e| e.to_string())?;
        got += c.len() as u64;
        DL.lock().unwrap().got = got;
    }
    drop(f);
    if got != SIZE {
        return Err(format!("받은 크기가 맞지 않습니다 ({got} / {SIZE}). 다시 누르면 이어 받습니다."));
    }
    std::fs::rename(&part, &dest).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn model_is_where_jobs_look() {
        // 작업 기본 경로(JobSpec::default)와 받는 경로가 같아야 받은 뒤 바로 쓴다
        assert_eq!(super::path(), crate::pipeline::JobSpec::default().model);
    }
}
