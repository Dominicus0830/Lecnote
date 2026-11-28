// lecnote MCP 서버(stdio): Claude가 강의 데이터를 꺼내고 교정을 저장하는 도구. 모든 처리는 daemon HTTP에 맡긴다.

use base64::Engine;
use rmcp::{
    ErrorData, ServerHandler, ServiceExt,
    handler::server::{
        router::{prompt::PromptRouter, tool::ToolRouter},
        wrapper::Parameters,
    },
    model::{CallToolResult, ContentBlock, PromptMessage, Role, ServerCapabilities, ServerConfig},
    prompt, prompt_handler, prompt_router, schemars, tool, tool_handler, tool_router,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::time::Duration;

type R = Result<CallToolResult, ErrorData>;

fn ok(t: impl Into<String>) -> R {
    Ok(CallToolResult::success(vec![ContentBlock::text(t.into())]))
}
/// 도구 실패는 프로토콜 에러가 아니라 Claude가 읽고 대응할 수 있는 에러 결과로 돌려준다.
fn fail(t: impl Into<String>) -> R {
    Ok(CallToolResult::error(vec![ContentBlock::text(t.into())]))
}

fn home() -> PathBuf {
    std::env::var_os("LECNOTE_HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(std::env::var_os("APPDATA").unwrap_or_default()).join("lecnote"))
}

/// LECNOTE_SCOPE: `lecture:42` | `subject:자료구조` | `all`(기본). 앱 채팅이 세션마다 넣어 범위를 강제한다.
#[derive(Debug, Clone, PartialEq)]
enum Scope {
    All,
    Lecture(i64),
    Subject(String),
}

fn parse_scope(s: &str) -> Scope {
    match s.split_once(':') {
        Some(("lecture", n)) => n.trim().parse().map(Scope::Lecture).unwrap_or(Scope::Lecture(-1)), // 잘못된 값은 아무것도 허용 안 함
        Some(("subject", x)) => Scope::Subject(x.trim().to_string()),
        _ if s.trim() == "all" || s.trim().is_empty() => Scope::All,
        _ => Scope::Lecture(-1),
    }
}

#[derive(Clone)]
struct Lecnote {
    http: reqwest::Client,
    scope: Scope,
    tool_router: ToolRouter<Self>,
    prompt_router: PromptRouter<Self>,
}

// ---- 도구 입력 ----
#[derive(Deserialize, schemars::JsonSchema)]
struct LectureId {
    lecture_id: i64,
}
/// MCP 프롬프트 인자는 규격상 항상 문자열로 온다 ("/…correct_lecture 1" → "1").
#[derive(Deserialize, schemars::JsonSchema)]
struct PromptLecture {
    /// 강의 id (숫자)
    lecture_id: String,
}
#[derive(Deserialize, schemars::JsonSchema)]
struct JobId {
    job_id: i64,
}
#[derive(Deserialize, schemars::JsonSchema)]
struct Import {
    /// 영상(mp4 등) 또는 녹음(mp3 등) 파일 절대 경로
    media_path: String,
    /// 슬라이드/교재 PDF 절대 경로 (선택)
    #[serde(default)]
    pdfs: Vec<String>,
    subject: Option<String>,
    title: Option<String>,
}
#[derive(Deserialize, schemars::JsonSchema)]
struct SlidesReq {
    lecture_id: i64,
    /// 시작 슬라이드 번호 (1부터)
    from: i64,
    /// 끝 번호. from부터 최대 5장
    to: Option<i64>,
}
#[derive(Deserialize, schemars::JsonSchema)]
struct SlideReq {
    lecture_id: i64,
    slide_no: i64,
}
#[derive(Serialize, Deserialize, schemars::JsonSchema)]
struct EditArg {
    /// 원문(교정본이 있으면 교정본)에서 대략 몇 번째 글자인지. 같은 구절이 여러 번 나올 때만 필요
    at: Option<usize>,
    /// 바꿀 구절 (원문 그대로, ⟦ ⟧ 표시는 있어도 됨)
    from: String,
    to: String,
    reason: Option<String>,
}
#[derive(Deserialize, schemars::JsonSchema)]
struct Correction {
    lecture_id: i64,
    slide_no: i64,
    /// 바뀐 부분만. 전문을 다시 쓰지 말 것
    edits: Vec<EditArg>,
    /// 이 슬라이드 내용 요약 1~3문장
    summary: Option<String>,
    /// 슬라이드/구간 제목 (목차용)
    title: Option<String>,
    notes: Option<String>,
}
#[derive(Deserialize, schemars::JsonSchema)]
struct Subject {
    subject: String,
}
#[derive(Deserialize, schemars::JsonSchema)]
struct AddTerms {
    subject: String,
    terms: Vec<String>,
}

impl Lecnote {
    fn new() -> Self {
        Self {
            http: reqwest::Client::new(),
            scope: parse_scope(&std::env::var("LECNOTE_SCOPE").unwrap_or_default()),
            tool_router: Self::tool_router(),
            prompt_router: Self::prompt_router(),
        }
    }

    /// daemon.json(포트, 토큰)을 매번 읽는다 → daemon이 재시작돼도 따라간다.
    fn conn(&self) -> Option<(String, String, u64)> {
        let v: Value = serde_json::from_slice(&std::fs::read(home().join("daemon.json")).ok()?).ok()?;
        Some((format!("http://127.0.0.1:{}", v["port"]), v["token"].as_str()?.to_string(), v["pid"].as_u64().unwrap_or(0)))
    }

    /// daemon이 안 떠 있으면 같은 폴더의 lecnote-daemon.exe를 분리 프로세스로 띄운다.
    /// MCP 서버는 Claude 세션과 같이 죽지만 1시간짜리 인식은 daemon에서 계속돼야 하므로 (PROMPT 3장).
    async fn ensure_daemon(&self) -> Result<(String, String), String> {
        if let Some((base, tok, _)) = self.conn() {
            if self.http.get(format!("{base}/lectures")).bearer_auth(&tok).timeout(Duration::from_secs(2)).send().await.is_ok() {
                return Ok((base, tok));
            }
        }
        let old_pid = self.conn().map_or(0, |c| c.2);
        let exe = std::env::current_exe().map_err(|e| e.to_string())?.with_file_name("lecnote-daemon.exe");
        let mut cmd = std::process::Command::new(&exe);
        // stdout은 MCP 프로토콜 전용이라 daemon 출력이 섞이면 안 된다 → 전부 null
        cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const DETACHED_PROCESS: u32 = 0x0000_0008;
            const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
            cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
        }
        cmd.spawn().map_err(|e| format!("daemon 실행 실패 ({}): {e}", exe.display()))?;
        for _ in 0..75 {
            tokio::time::sleep(Duration::from_millis(200)).await;
            if let Some((base, tok, pid)) = self.conn() {
                if pid != old_pid && self.http.get(format!("{base}/lectures")).bearer_auth(&tok).send().await.is_ok() {
                    return Ok((base, tok));
                }
            }
        }
        Err("daemon이 15초 안에 뜨지 않음".into())
    }

    /// daemon 호출. 성공이면 본문, 아니면 에러 메시지.
    async fn call(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<reqwest::Response, String> {
        let (base, tok) = self.ensure_daemon().await?;
        let mut rq = self.http.request(method, format!("{base}{path}")).bearer_auth(tok);
        if let Some(b) = body {
            rq = rq.json(&b);
        }
        let r = rq.send().await.map_err(|e| e.to_string())?;
        if r.status().is_success() { Ok(r) } else { Err(format!("{}: {}", r.status(), r.text().await.unwrap_or_default())) }
    }

    async fn get_text(&self, path: &str) -> R {
        match self.call(reqwest::Method::GET, path, None).await {
            Ok(r) => ok(r.text().await.unwrap_or_default()),
            Err(e) => fail(e),
        }
    }

    async fn lectures(&self) -> Result<Vec<Value>, String> {
        self.call(reqwest::Method::GET, "/lectures", None).await?.json().await.map_err(|e| e.to_string())
    }

    /// 범위 밖 강의면 Err(거절 메시지)
    async fn check(&self, lecture: i64) -> Result<(), String> {
        let deny = || Err(format!("범위 밖 강의입니다 (lecture {lecture}, 이 세션 범위 {:?})", self.scope));
        match &self.scope {
            Scope::All => Ok(()),
            Scope::Lecture(n) if *n == lecture => Ok(()),
            Scope::Lecture(_) => deny(),
            Scope::Subject(s) => {
                let ok = self.lectures().await?.iter().any(|l| l["id"] == lecture && l["subject"].as_str() == Some(s));
                if ok { Ok(()) } else { deny() }
            }
        }
    }

    async fn check_subject(&self, subject: &str) -> Result<(), String> {
        match &self.scope {
            Scope::All => Ok(()),
            Scope::Subject(s) if s == subject => Ok(()),
            Scope::Lecture(n) => {
                let ok = self.lectures().await?.iter().any(|l| l["id"] == *n && l["subject"].as_str() == Some(subject));
                if ok { Ok(()) } else { Err(format!("범위 밖 과목입니다 ({subject})")) }
            }
            _ => Err(format!("범위 밖 과목입니다 ({subject})")),
        }
    }
}

macro_rules! guard {
    ($e:expr) => {
        if let Err(m) = $e {
            return fail(m);
        }
    };
}

#[tool_router]
impl Lecnote {
    #[tool(description = "강의 목록 (id, 제목, 과목, 상태, 슬라이드 수, 교정한 슬라이드 수). 범위 안의 강의만.")]
    async fn list_lectures(&self) -> R {
        let ls = match self.lectures().await {
            Ok(l) => l,
            Err(e) => return fail(e),
        };
        let mut out = String::new();
        for l in &ls {
            let id = l["id"].as_i64().unwrap_or(-1);
            if self.check(id).await.is_err() {
                continue;
            }
            out += &format!(
                "{} {} | 과목 {} | {} | 슬라이드 {} | 교정 {}/{}\n",
                id, l["title"].as_str().unwrap_or(""), l["subject"].as_str().unwrap_or("-"), l["status"].as_str().unwrap_or(""),
                l["slides"], l["corrected"], l["slides"]
            );
        }
        ok(if out.is_empty() { "강의 없음".into() } else { out })
    }

    #[tool(description = "영상 또는 녹음 파일로 강의를 만들고 처리 작업을 시작한다. PDF는 선택. job_status로 진행 확인.")]
    async fn import_lecture(&self, Parameters(a): Parameters<Import>) -> R {
        let subject = match &self.scope {
            Scope::All => a.subject,
            Scope::Subject(s) => Some(s.clone()),
            Scope::Lecture(_) => return fail("강의 범위 세션에서는 새 강의를 추가할 수 없습니다"),
        };
        let body = json!({ "media": a.media_path, "pdfs": a.pdfs, "subject": subject, "title": a.title });
        match self.call(reqwest::Method::POST, "/jobs", Some(body)).await {
            Ok(r) => ok(r.text().await.unwrap_or_default()),
            Err(e) => fail(e),
        }
    }

    #[tool(description = "처리 작업 상태: 단계(stt/slides/match/align/job), 상태, 진행률(%).")]
    async fn job_status(&self, Parameters(j): Parameters<JobId>) -> R {
        self.get_text(&format!("/jobs/{}", j.job_id)).await
    }

    #[tool(description = "강의 목차: 슬라이드 번호, 시간 구간, 제목 1줄, 교정 여부(✓). 이미지 없음. 교정/요약 전에 먼저 부른다.")]
    async fn get_outline(&self, Parameters(l): Parameters<LectureId>) -> R {
        guard!(self.check(l.lecture_id).await);
        self.get_text(&format!("/lectures/{}/outline", l.lecture_id)).await
    }

    #[tool(description = "슬라이드 텍스트(PDF) + 그 구간 원문 발화 + 기존 교정본. 한 번에 최대 5장. 저신뢰 단어는 ⟦단어|확률⟧로 표시된다.")]
    async fn get_slides(&self, Parameters(s): Parameters<SlidesReq>) -> R {
        guard!(self.check(s.lecture_id).await);
        let to = s.to.map_or(String::new(), |t| format!("&to={t}"));
        self.get_text(&format!("/lectures/{}/slides?from={}{to}", s.lecture_id, s.from)).await
    }

    #[tool(description = "슬라이드 화면 이미지 1장. 도표, 수식, 판서처럼 텍스트로 판단이 안 될 때만 쓴다 (토큰이 많이 든다).")]
    async fn get_slide_image(&self, Parameters(s): Parameters<SlideReq>) -> R {
        guard!(self.check(s.lecture_id).await);
        match self.call(reqwest::Method::GET, &format!("/lectures/{}/slides/{}/image", s.lecture_id, s.slide_no), None).await {
            Ok(r) => match r.bytes().await {
                Ok(b) => Ok(CallToolResult::success(vec![ContentBlock::image(base64::engine::general_purpose::STANDARD.encode(&b), "image/webp")])),
                Err(e) => fail(e.to_string()),
            },
            Err(e) => fail(e),
        }
    }

    #[tool(description = "교정 저장. 전문을 다시 쓰지 말고 바뀐 부분만 edits로 보낸다. 서버가 원문에 적용하고 새 버전으로 저장한다 (원문은 보존). 결과에 못 찾은 edit과 숫자가 바뀐 곳이 나온다.")]
    async fn save_correction(&self, Parameters(c): Parameters<Correction>) -> R {
        guard!(self.check(c.lecture_id).await);
        let body = json!({ "edits": c.edits, "summary": c.summary, "title": c.title, "notes": c.notes });
        match self.call(reqwest::Method::POST, &format!("/lectures/{}/slides/{}/correction", c.lecture_id, c.slide_no), Some(body)).await {
            Ok(r) => ok(r.text().await.unwrap_or_default()),
            Err(e) => fail(e),
        }
    }

    #[tool(description = "과목 용어집 (한 줄에 용어 하나, '# claude'는 Claude가 추가한 용어).")]
    async fn get_glossary(&self, Parameters(s): Parameters<Subject>) -> R {
        guard!(self.check_subject(&s.subject).await);
        self.get_text(&format!("/glossary/{}", s.subject)).await
    }

    #[tool(description = "교정 중 발견한 전공 용어를 과목 용어집에 추가 (이미 있는 용어는 건너뜀).")]
    async fn add_glossary_terms(&self, Parameters(a): Parameters<AddTerms>) -> R {
        guard!(self.check_subject(&a.subject).await);
        match self.call(reqwest::Method::POST, &format!("/glossary/{}", a.subject), Some(json!({ "terms": a.terms }))).await {
            Ok(r) => ok(r.text().await.unwrap_or_default()),
            Err(e) => fail(e),
        }
    }
}

#[prompt_router]
impl Lecnote {
    #[prompt(name = "correct_lecture", description = "강의 음성 인식 결과를 슬라이드 기준으로 교정한다 (5장씩, 바뀐 부분만 저장).")]
    async fn correct_lecture(&self, Parameters(l): Parameters<PromptLecture>) -> Vec<PromptMessage> {
        let id = l.lecture_id.trim();
        vec![PromptMessage::new_text(
            Role::User,
            format!(
                "lecnote 강의 {id}의 음성 인식 결과를 교정해 줘. 순서와 규칙:\n\
                 1. get_outline({id})으로 전체 구조를 본다.\n\
                 2. get_slides로 5장씩 읽는다. 슬라이드 텍스트(PDF)를 근거로 오인식을 고친다.\n\
                 3. ⟦단어|확률⟧ 저신뢰 단어는 슬라이드나 문맥으로 확정할 수 있을 때만 고친다. 확정 못 하면 [?원문]으로 남긴다. 지어내지 말 것.\n\
                 4. 숫자, 수식, 코드는 슬라이드에 근거가 있을 때만 고친다.\n\
                 5. 군말 제거는 하지 않는다 (로컬에서 처리).\n\
                 6. 영어로 말한 전공 용어는 영어 철자로 (예: 씬 → cin).\n\
                 7. 슬라이드마다 save_correction에 바뀐 부분만 edits로 보내고, title(제목 1줄)과 summary(1~3문장)를 같이 넣는다. 그다음 5장으로.\n\
                 8. review=skip인 슬라이드는 건너뛰고 review=full은 꼼꼼히 본다.\n\
                 9. 결과에 failed나 numeric_changes가 있으면 확인하고 필요하면 다시 저장한다.\n\
                 10. 끝나면 새로 확인한 전공 용어를 add_glossary_terms로 과목 용어집에 추가한다 (과목이 없으면 생략).\n\
                 11. get_slide_image는 텍스트로 판단이 안 될 때만 쓴다.\n\
                 채팅에는 교정한 슬라이드 수와 남은 [?원문] 개수만 짧게 보고한다."
            ),
        )]
    }
}

#[tool_handler(router = self.tool_router)]
#[prompt_handler(router = self.prompt_router)]
impl ServerHandler for Lecnote {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().enable_prompts().build()).with_instructions(
            "lecnote: 강의 영상/녹음의 슬라이드별 노트. 데이터는 이 도구로만 가져온다. 한 번에 최대 5장, 이미지는 꼭 필요할 때만.",
        )
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    // 로그는 stderr로만 (stdout은 MCP 프로토콜)
    let svc = Lecnote::new().serve(rmcp::transport::stdio()).await?;
    svc.waiting().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scope_parsing() {
        assert_eq!(parse_scope("lecture:42"), Scope::Lecture(42));
        assert_eq!(parse_scope("subject:자료구조"), Scope::Subject("자료구조".into()));
        assert_eq!(parse_scope("all"), Scope::All);
        assert_eq!(parse_scope(""), Scope::All);
        // 오타는 전부 허용이 아니라 전부 거부
        assert_eq!(parse_scope("lectur:1"), Scope::Lecture(-1));
        assert_eq!(parse_scope("lecture:abc"), Scope::Lecture(-1));
    }
}
