// daemon 찾기(daemon.json), 꺼져 있으면 분리 프로세스로 실행, 토큰 붙여 HTTP 호출. MCP 서버와 Tauri 앱이 같이 쓴다.

use serde_json::Value;
use std::path::PathBuf;
use std::time::Duration;

pub use reqwest::{Method, Response};

pub struct Daemon {
    pub http: reqwest::Client,
    /// 꺼져 있을 때 띄울 lecnote-daemon.exe
    exe: PathBuf,
    /// 동시 호출(앱 시작 때 목록 두 개)이 각자 daemon을 띄우지 않게 확인·실행을 한 번에 하나씩
    /// ponytail: 프로세스 안에서만 막는다. MCP와 앱이 같은 순간 띄우면 여전히 둘, 그때는 daemon 쪽 단일 실행 잠금
    starting: tokio::sync::Mutex<()>,
}

impl Daemon {
    pub fn new(exe: PathBuf) -> Self {
        Self { http: reqwest::Client::new(), exe, starting: tokio::sync::Mutex::new(()) }
    }

    /// daemon.json(포트, 토큰, pid)을 매번 읽는다 → daemon이 재시작돼도 따라간다.
    fn conn() -> Option<(String, String, u64)> {
        let v: Value = serde_json::from_slice(&std::fs::read(lecnote_core::home().join("daemon.json")).ok()?).ok()?;
        Some((format!("http://127.0.0.1:{}", v["port"]), v["token"].as_str()?.to_string(), v["pid"].as_u64().unwrap_or(0)))
    }

    async fn alive(&self, base: &str, tok: &str) -> bool {
        self.http.get(format!("{base}/lectures")).bearer_auth(tok).timeout(Duration::from_secs(2)).send().await.is_ok()
    }

    /// 살아 있는 daemon의 (주소, 토큰). 없으면 띄운다.
    /// 클라이언트(MCP 세션, 앱 창)가 닫혀도 1시간짜리 인식은 계속돼야 하므로 분리 프로세스로 (PROMPT 3장).
    pub async fn ensure(&self) -> Result<(String, String), String> {
        let _one = self.starting.lock().await;
        if let Some((base, tok, _)) = Self::conn() {
            if self.alive(&base, &tok).await {
                return Ok((base, tok));
            }
        }
        let old_pid = Self::conn().map_or(0, |c| c.2);
        let mut cmd = std::process::Command::new(&self.exe);
        // MCP 서버의 stdout은 프로토콜 전용이라 daemon 출력이 섞이면 안 된다 → 전부 null
        cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const DETACHED_PROCESS: u32 = 0x0000_0008;
            const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
            cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
        }
        cmd.spawn().map_err(|e| format!("daemon 실행 실패 ({}): {e}", self.exe.display()))?;
        for _ in 0..75 {
            tokio::time::sleep(Duration::from_millis(200)).await;
            if let Some((base, tok, pid)) = Self::conn() {
                if pid != old_pid && self.alive(&base, &tok).await {
                    return Ok((base, tok));
                }
            }
        }
        Err("daemon이 15초 안에 뜨지 않음".into())
    }

    /// 성공 응답만 Ok. 실패면 "상태: 본문" 메시지.
    pub async fn request(&self, method: Method, path: &str, body: Option<Value>) -> Result<Response, String> {
        let (base, tok) = self.ensure().await?;
        let mut rq = self.http.request(method, format!("{base}{path}")).bearer_auth(tok);
        if let Some(b) = body {
            rq = rq.json(&b);
        }
        let r = rq.send().await.map_err(|e| e.to_string())?;
        if r.status().is_success() { Ok(r) } else { Err(format!("{}: {}", r.status(), r.text().await.unwrap_or_default())) }
    }
}
