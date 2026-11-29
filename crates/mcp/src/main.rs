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
use lecnote_client::{Daemon, Method};
use std::sync::Arc;

type R = Result<CallToolResult, ErrorData>;
/// 쪽 이미지 여러 장 (한 번에 최대 4쪽: 쪽당 이미지 토큰이 커서)
const MAX_VIEW: usize = 4;


fn ok(t: impl Into<String>) -> R {
    Ok(CallToolResult::success(vec![ContentBlock::text(t.into())]))
}
/// 도구 실패는 프로토콜 에러가 아니라 Claude가 읽고 대응할 수 있는 에러 결과로 돌려준다.
fn fail(t: impl Into<String>) -> R {
    Ok(CallToolResult::error(vec![ContentBlock::text(t.into())]))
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
    daemon: Arc<Daemon>,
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

#[derive(Serialize, Deserialize, schemars::JsonSchema)]
struct CardArg {
    /// qa(질문/답) 또는 cloze(앞면에 {{답}} 빈칸)
    kind: String,
    /// 질문, 또는 {{답}}이 들어간 문장
    front: String,
    /// qa의 답. cloze면 보충 설명(선택)
    #[serde(default)]
    back: String,
    /// 근거 강의 id (선택)
    lecture_id: Option<i64>,
    /// 근거 슬라이드 번호 (선택)
    slide_no: Option<i64>,
    /// 카드가 다루는 개념 이름 (2~15자, 같은 개념은 늘 같은 이름. 약한 개념 집계용)
    concept: Option<String>,
}
#[derive(Deserialize, schemars::JsonSchema)]
struct AddCards {
    /// 과목 이름. 세션 범위가 정해져 있으면 생략 가능
    subject: Option<String>,
    cards: Vec<CardArg>,
}

#[derive(Serialize, Deserialize, schemars::JsonSchema)]
struct QuestionArg {
    /// mcq(객관식) 또는 short(단답)
    kind: String,
    /// Bloom 수준: 기억/이해/적용/분석/평가/창조
    level: Option<String>,
    /// 문제 (마크다운, 코드는 ```cpp 블록)
    stem: String,
    /// 객관식 선지 (번호 없이 내용만)
    #[serde(default)]
    choices: Vec<String>,
    /// mcq: 정답 선지 번호(1부터) / short: 모범 답안
    answer: String,
    /// 정답 이유 + 주요 오답이 틀린 이유 (마크다운)
    explanation: String,
    lecture_id: Option<i64>,
    /// 근거 슬라이드 번호
    slide_no: Option<i64>,
    /// 묻는 개념 이름 (2~15자, 같은 개념은 늘 같은 이름. 약한 개념 집계용)
    concept: Option<String>,
}
#[derive(Deserialize, schemars::JsonSchema)]
struct SaveDigest {
    lecture_id: i64,
    slide_no: i64,
    /// 정리본 마크다운 (불릿 3~8개)
    body: String,
}
#[derive(Deserialize, schemars::JsonSchema)]
struct SaveNote {
    /// summary(개념 단위 요약 노트), map(Mermaid 개념도), guide(과목 전체·시험 범위 학습 자료)
    kind: String,
    /// 노트 제목 (예: "05회차 제어문 요약")
    title: String,
    /// 마크다운 본문. map은 ```mermaid 블록 + 아래 근거 목록
    body: String,
    /// 과목 이름. 세션 범위가 정해져 있으면 생략 가능
    subject: Option<String>,
    /// 다루는 회차 (선택)
    lecture_id: Option<i64>,
    /// 시험 대비 학습 자료면 그 시험 id (요청 문장에 적혀 있음)
    exam_id: Option<i64>,
}
#[derive(Deserialize, schemars::JsonSchema)]
struct AddExam {
    /// 시험 이름 (예: "중간고사", "퀴즈 2")
    name: String,
    /// YYYY-MM-DD (모르면 생략)
    date: Option<String>,
    /// 범위 회차 id 목록
    #[serde(default)]
    lecture_ids: Vec<i64>,
    /// 과목 이름. 세션 범위가 정해져 있으면 생략 가능
    subject: Option<String>,
}
#[derive(Deserialize, schemars::JsonSchema)]
struct ViewPages {
    /// get_canvas의 [파일 id] (Canvas 파일) — material_id와 둘 중 하나
    file_id: Option<i64>,
    /// get_materials의 [자료 id] (직접 넣은 자료) — file_id와 둘 중 하나
    material_id: Option<i64>,
    /// 첫 쪽 (1부터)
    from: usize,
    /// 마지막 쪽 (생략하면 from 한 쪽). 한 번에 4쪽까지
    to: Option<usize>,
    /// 과목 이름. 세션 범위가 정해져 있으면 생략 가능
    subject: Option<String>,
}
#[derive(Deserialize, schemars::JsonSchema)]
struct ReadMaterial {
    /// get_materials 목록의 [자료 id]
    material_id: i64,
}
#[derive(Deserialize, schemars::JsonSchema)]
struct ReadCanvasFile {
    /// get_canvas 파일 목록의 [파일 id]
    file_id: i64,
    /// 과목 이름. 세션 범위가 정해져 있으면 생략 가능
    subject: Option<String>,
}
#[derive(Deserialize, schemars::JsonSchema)]
struct OptSubject {
    /// 과목 이름. 세션 범위가 정해져 있으면 생략 가능
    subject: Option<String>,
}
#[derive(Deserialize, schemars::JsonSchema)]
struct SaveQuiz {
    /// 퀴즈 제목 (예: "05회차 반복문 확인 퀴즈")
    title: String,
    /// 과목 이름. 세션 범위가 정해져 있으면 생략 가능
    subject: Option<String>,
    /// 퀴즈가 다루는 회차 (선택)
    lecture_id: Option<i64>,
    questions: Vec<QuestionArg>,
}

impl Lecnote {
    fn new() -> Self {
        // daemon은 MCP 서버와 같은 폴더에 설치된다
        let exe = std::env::current_exe().unwrap_or_default().with_file_name("lecnote-daemon.exe");
        Self {
            daemon: Arc::new(Daemon::new(exe)),
            scope: parse_scope(&std::env::var("LECNOTE_SCOPE").unwrap_or_default()),
            tool_router: Self::tool_router(),
            prompt_router: Self::prompt_router(),
        }
    }

    /// daemon 호출 (꺼져 있으면 띄운다). 성공이면 응답, 아니면 에러 메시지.
    async fn call(&self, method: Method, path: &str, body: Option<Value>) -> Result<lecnote_client::Response, String> {
        self.daemon.request(method, path, body).await
    }

    async fn get_text(&self, path: &str) -> R {
        match self.call(Method::GET, path, None).await {
            Ok(r) => ok(r.text().await.unwrap_or_default()),
            Err(e) => fail(e),
        }
    }

    async fn lectures(&self) -> Result<Vec<Value>, String> {
        self.call(Method::GET, "/lectures", None).await?.json().await.map_err(|e| e.to_string())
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

    /// 카드·퀴즈를 저장할 과목 이름: 세션 범위가 정하고, 범위가 전체일 때만 인자를 쓴다
    async fn target_subject(&self, arg: Option<String>) -> Result<String, String> {
        let subject = match &self.scope {
            Scope::Subject(s) => s.clone(),
            Scope::Lecture(n) => {
                let ls = self.lectures().await?;
                ls.iter()
                    .find(|l| l["id"] == *n)
                    .and_then(|l| l["subject"].as_str())
                    .map(str::to_string)
                    .ok_or("이 강의는 과목이 없어 저장할 수 없습니다")?
            }
            Scope::All => arg.ok_or("subject(과목 이름)가 필요합니다")?,
        };
        self.check_subject(&subject).await?;
        Ok(subject)
    }

    /// 범위 과목의 id (daemon API가 id를 받는 곳에서)
    async fn subject_id(&self, arg: Option<String>) -> Result<i64, String> {
        let name = self.target_subject(arg).await?;
        let subjects: Vec<Value> = self.call(Method::GET, "/subjects", None).await?.json().await.map_err(|e| e.to_string())?;
        subjects.iter().find(|s| s["name"].as_str() == Some(&name)).and_then(|s| s["id"].as_i64()).ok_or_else(|| "과목이 없습니다".into())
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
        match self.call(Method::POST, "/jobs", Some(body)).await {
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
        match self.call(Method::GET, &format!("/lectures/{}/slides/{}/image", s.lecture_id, s.slide_no), None).await {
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
        match self.call(Method::POST, &format!("/lectures/{}/slides/{}/correction", c.lecture_id, c.slide_no), Some(body)).await {
            Ok(r) => ok(r.text().await.unwrap_or_default()),
            Err(e) => fail(e),
        }
    }

    #[tool(description = "암기 카드 저장 (한 번에 최대 50장). 카드 하나에 사실 하나. 정의·용어는 cloze(front에 {{답}} 빈칸 하나), 이유·적용은 qa(front 질문, back 답). 글은 일반 문장, 코드만 백틱. 같은 앞면의 카드는 건너뛴다. 결과에 저장/중복/거절 수.")]
    async fn add_cards(&self, Parameters(mut a): Parameters<AddCards>) -> R {
        let subject = match self.target_subject(a.subject.take()).await {
            Ok(s) => s,
            Err(e) => return fail(e),
        };
        for c in &mut a.cards {
            if let Scope::Lecture(n) = self.scope {
                c.lecture_id.get_or_insert(n);
            }
            if let Some(l) = c.lecture_id {
                guard!(self.check(l).await);
            }
        }
        let body = json!({ "subject": subject, "author": "claude", "cards": a.cards });
        match self.call(Method::POST, "/cards", Some(body)).await {
            Ok(r) => ok(r.text().await.unwrap_or_default()),
            Err(e) => fail(e),
        }
    }

    #[tool(description = "퀴즈 저장 (최대 30문항). 문항마다 kind mcq(choices 4개, answer = 정답 번호 1부터) 또는 short(answer = 모범 답안), level(기억/이해/적용/분석/평가/창조), stem(마크다운, 코드 블록 가능), explanation(정답 이유 + 주요 오답이 틀린 이유, 코드 문항은 추적 표), 근거 slide_no. \"모두 맞다\" 선지 금지. 저장 전에 정답을 다시 풀어 확인할 것.")]
    async fn save_quiz(&self, Parameters(mut a): Parameters<SaveQuiz>) -> R {
        let subject = match self.target_subject(a.subject.take()).await {
            Ok(s) => s,
            Err(e) => return fail(e),
        };
        if let Scope::Lecture(n) = self.scope {
            a.lecture_id.get_or_insert(n);
        }
        if let Some(l) = a.lecture_id {
            guard!(self.check(l).await);
        }
        for q in &a.questions {
            if let Some(l) = q.lecture_id {
                guard!(self.check(l).await);
            }
        }
        let body = json!({ "subject": subject, "lecture_id": a.lecture_id, "title": a.title, "author": "claude", "questions": a.questions });
        match self.call(Method::POST, "/quizzes", Some(body)).await {
            Ok(r) => ok(r.text().await.unwrap_or_default()),
            Err(e) => fail(e),
        }
    }

    #[tool(description = "슬라이드 정리본 저장 (리더의 '정리' 보기, 다시 저장하면 바뀜). 교정본·슬라이드 텍스트를 근거로 한눈에 읽히게: 불릿 3~8개, 한 불릿 한 문장. 군말·반복·잡담은 빼고 정의·규칙·조건·예시·교수 강조('강조:'로 시작)·시험 언급을 남긴다. 코드·수식·숫자는 그대로, 필요하면 ```cpp 블록. 근거에 없는 내용은 쓰지 않고 확신이 없으면 [?…]. 슬라이드마다 한 번씩.")]
    async fn save_digest(&self, Parameters(d): Parameters<SaveDigest>) -> R {
        guard!(self.check(d.lecture_id).await);
        match self.call(Method::POST, &format!("/lectures/{}/slides/{}/digest", d.lecture_id, d.slide_no), Some(json!({ "body": d.body }))).await {
            Ok(r) => ok(r.text().await.unwrap_or_default()),
            Err(e) => fail(e),
        }
    }

    #[tool(description = "학습 노트 저장. summary: 슬라이드 순서가 아닌 개념 단위 절, 절마다 근거 범위 [슬라이드 #n–#m]·확인 질문 2~3개, 끝에 '헷갈리는 점' 표. map: ```mermaid 개념도(노드 15개 이하, 간선마다 관계 라벨, accTitle 한 줄, 노드 7개 넘으면 graph TD 아니면 LR) + 바로 아래 근거 줄(슬라이드 번호만, 관계 내용 반복 금지). click·style·classDef·linkStyle·%%{init}·머리말(---) 금지. guide: 과목 전체·시험 범위 학습 자료. 순서 = ① 범위와 시험 정보 ② 회차별 핵심(근거 [03회차 #5]) ③ 개념 정리 표 ④ 헷갈리는 점 표 ⑤ 개념도 1개(선택) ⑥ 예상 문제 5~10개 ⑦ 맨 아래 '정답과 해설' ⑧ 시험 전 체크리스트. 시험 대비면 exam_id를 넣는다.")]
    async fn save_note(&self, Parameters(mut a): Parameters<SaveNote>) -> R {
        let subject = match self.target_subject(a.subject.take()).await {
            Ok(s) => s,
            Err(e) => return fail(e),
        };
        if let Scope::Lecture(n) = self.scope {
            a.lecture_id.get_or_insert(n);
        }
        if let Some(l) = a.lecture_id {
            guard!(self.check(l).await);
        }
        let body = json!({ "subject": subject, "lecture_id": a.lecture_id, "kind": a.kind, "title": a.title, "body": a.body, "author": "claude", "exam_id": a.exam_id });
        match self.call(Method::POST, "/notes", Some(body)).await {
            Ok(r) => ok(r.text().await.unwrap_or_default()),
            Err(e) => fail(e),
        }
    }

    #[tool(description = "Canvas(학교 e-campus)에서 가져온 과목 공지·과제/퀴즈 마감·강의계획서·파일 목록(동기화된 것). 시험·퀴즈 일정과 범위, 교수 공지를 찾을 때 쓴다. 날짜는 Canvas 원문(UTC ISO).")]
    async fn get_canvas(&self, Parameters(a): Parameters<OptSubject>) -> R {
        let id = match self.subject_id(a.subject).await {
            Ok(i) => i,
            Err(e) => return fail(e),
        };
        let items: Vec<Value> = match self.call(Method::GET, &format!("/subjects/{id}/canvas/items"), None).await {
            Ok(r) => r.json().await.unwrap_or_default(),
            Err(e) => return fail(e),
        };
        if items.is_empty() {
            return ok("Canvas 항목 없음 (과목이 Canvas와 연결되지 않았거나 아직 동기화하지 않음)");
        }
        let mut out = String::new();
        for (kind, head) in [("syllabus", "## 강의계획서"), ("announcement", "## 공지"), ("assignment", "## 과제·퀴즈"), ("file", "## 파일")] {
            let list: Vec<&Value> = items.iter().filter(|i| i["kind"] == kind).collect();
            if list.is_empty() {
                continue;
            }
            out += &format!("{head}\n");
            for i in list {
                let date = i["due_at"].as_str().map(|d| format!(" (마감 {d})")).or(i["at"].as_str().map(|d| format!(" ({d})"))).unwrap_or_default();
                if kind == "file" {
                    // 파일은 id와 출처(주차·과제 첨부)만. 내용은 read_canvas_file로
                    let from = i["body"].as_str().filter(|b| !b.is_empty()).map(|b| format!(" · {b}")).unwrap_or_default();
                    out += &format!("- [파일 id {}] {}{from}\n", i["canvas_id"], i["title"].as_str().unwrap_or(""));
                    continue;
                }
                out += &format!("- {}{date}\n", i["title"].as_str().unwrap_or(""));
                // 본문은 길면 자른다 (토큰 절약)
                let body: String = i["body"].as_str().unwrap_or("").chars().take(if kind == "syllabus" { 6000 } else { 1500 }).collect();
                if !body.is_empty() {
                    out += &format!("  {}\n", body.replace('\n', "\n  "));
                }
            }
        }
        ok(out)
    }

    #[tool(description = "Canvas 파일(강의노트·과제 첨부 등)의 글자를 읽는다. file_id는 get_canvas 파일 목록의 [파일 id]. PDF는 쪽마다, hwpx·docx·pptx·xlsx는 본문 글자. 처음 읽으면 Canvas에서 받아 둔다. 길면 앞부분만.")]
    async fn read_canvas_file(&self, Parameters(a): Parameters<ReadCanvasFile>) -> R {
        let id = match self.subject_id(a.subject).await {
            Ok(i) => i,
            Err(e) => return fail(e),
        };
        let v: Value = match self.call(Method::GET, &format!("/subjects/{id}/canvas/files/{}/text", a.file_id), None).await {
            Ok(r) => r.json().await.unwrap_or_default(),
            Err(e) => return fail(e),
        };
        // 강의노트 한 장(수십 쪽)은 다 넣되, 교재 통째는 잘라 토큰을 아낀다
        const MAX: usize = 60_000;
        let text = v["text"].as_str().unwrap_or("");
        let n = text.chars().count();
        let cut: String = text.chars().take(MAX).collect();
        let more = if n > MAX { format!("\n\n(앞 {MAX}자만. 전체 {n}자)") } else { String::new() };
        let scan = if v["scanned"] == true { format!("\n\n(이 PDF는 글자 층이 거의 없는 스캔·필기본입니다. 전체 {}쪽. 내용은 view_pages로 쪽 이미지를 보세요(한 번에 4쪽까지).)", v["pages"]) } else { String::new() };
        ok(format!("# {} ({})\n\n{cut}{more}{scan}", v["title"].as_str().unwrap_or(""), v["from"].as_str().unwrap_or("")))
    }

    #[tool(description = "사용자가 과목에 직접 넣은 자료(주차학습에서 받은 강의노트 PDF 등) 목록. 내용은 read_material로 읽는다.")]
    async fn get_materials(&self, Parameters(a): Parameters<OptSubject>) -> R {
        let id = match self.subject_id(a.subject).await {
            Ok(i) => i,
            Err(e) => return fail(e),
        };
        let list: Vec<Value> = match self.call(Method::GET, &format!("/subjects/{id}/materials"), None).await {
            Ok(r) => r.json().await.unwrap_or_default(),
            Err(e) => return fail(e),
        };
        if list.is_empty() {
            return ok("과목 자료 없음 (사용자가 과목의 자료 메뉴에 파일을 넣으면 생긴다)");
        }
        // 경로는 넣지 않는다 (사용자 폴더 구조가 필요 없음)
        let ext = |m: &Value| m["path"].as_str().and_then(|p| p.rsplit_once('.')).map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
        ok(list.iter().map(|m| format!("- [자료 id {}] {} ({}, {})", m["id"], m["title"].as_str().unwrap_or(""), ext(m), m["added_at"].as_str().unwrap_or(""))).collect::<Vec<_>>().join("\n"))
    }

    #[tool(description = "과목 자료의 글자를 읽는다. material_id는 get_materials의 [자료 id]. PDF는 쪽마다, hwpx·docx·pptx·xlsx는 본문 글자. 길면 앞부분만.")]
    async fn read_material(&self, Parameters(a): Parameters<ReadMaterial>) -> R {
        let v: Value = match self.call(Method::GET, &format!("/materials/{}/text", a.material_id), None).await {
            Ok(r) => r.json().await.unwrap_or_default(),
            Err(e) => return fail(e),
        };
        const MAX: usize = 60_000;
        let text = v["text"].as_str().unwrap_or("");
        let n = text.chars().count();
        let cut: String = text.chars().take(MAX).collect();
        let more = if n > MAX { format!("\n\n(앞 {MAX}자만. 전체 {n}자)") } else { String::new() };
        let scan = if v["scanned"] == true { format!("\n\n(이 PDF는 글자 층이 거의 없는 스캔·필기본입니다. 전체 {}쪽. 내용은 view_pages로 쪽 이미지를 보세요(한 번에 4쪽까지).)", v["pages"]) } else { String::new() };
        ok(format!("# {}\n\n{cut}{more}{scan}", v["title"].as_str().unwrap_or("")))
    }

    #[tool(description = "PDF 쪽을 이미지로 본다(스캔·필기 강의노트처럼 글자 층이 없을 때, 수식·그림을 볼 때). file_id(get_canvas) 또는 material_id(get_materials) 중 하나와 쪽 범위. 한 번에 4쪽까지 — 쪽당 사용량이 크니 필요한 쪽만.")]
    async fn view_pages(&self, Parameters(a): Parameters<ViewPages>) -> R {
        let to = a.to.unwrap_or(a.from).max(a.from);
        if a.from == 0 || to - a.from + 1 > MAX_VIEW {
            return fail(format!("쪽은 1부터, 한 번에 {MAX_VIEW}쪽까지 볼 수 있습니다."));
        }
        let base = match (a.file_id, a.material_id) {
            (Some(f), None) => match self.subject_id(a.subject).await {
                Ok(id) => format!("/subjects/{id}/canvas/files/{f}/page"),
                Err(e) => return fail(e),
            },
            (None, Some(m)) => format!("/materials/{m}/page"),
            _ => return fail("file_id와 material_id 중 하나만 주세요."),
        };
        let mut out = Vec::new();
        for p in a.from..=to {
            match self.call(Method::GET, &format!("{base}/{p}"), None).await {
                Ok(r) => match r.bytes().await {
                    Ok(b) => {
                        out.push(ContentBlock::text(format!("{p}쪽")));
                        out.push(ContentBlock::image(base64::engine::general_purpose::STANDARD.encode(&b), "image/jpeg"));
                    }
                    Err(e) => return fail(e.to_string()),
                },
                // 범위를 넘으면 거기서 멈춘다 (앞 쪽은 돌려줌)
                Err(e) if !out.is_empty() => {
                    out.push(ContentBlock::text(e));
                    break;
                }
                Err(e) => return fail(e),
            }
        }
        Ok(CallToolResult::success(out))
    }

    #[tool(description = "시험 등록(시험 대비 탭에 나타남). Canvas 공지·강의계획서에서 찾은 중간·기말·퀴즈를 넣는다. date는 YYYY-MM-DD(현지), lecture_ids는 list_lectures로 확인한 범위 회차 id. 이미 같은 이름의 시험이 있으면 만들지 말 것.")]
    async fn add_exam(&self, Parameters(a): Parameters<AddExam>) -> R {
        let id = match self.subject_id(a.subject).await {
            Ok(i) => i,
            Err(e) => return fail(e),
        };
        for l in &a.lecture_ids {
            guard!(self.check(*l).await);
        }
        let body = json!({ "subject_id": id, "name": a.name, "date": a.date, "lectures": a.lecture_ids });
        match self.call(Method::POST, "/exams", Some(body)).await {
            Ok(r) => ok(r.text().await.unwrap_or_default()),
            Err(e) => fail(e),
        }
    }

    #[tool(description = "과목의 개념 이름과 최근 결과(약한 순). 카드·퀴즈를 저장하기 전에 불러 기존 개념 이름을 그대로 쓰고, 약한 개념을 다시 묻는 문항을 만든다.")]
    async fn list_concepts(&self, Parameters(a): Parameters<OptSubject>) -> R {
        let subject = match self.target_subject(a.subject).await {
            Ok(s) => s,
            Err(e) => return fail(e),
        };
        let subjects: Vec<Value> = match self.call(Method::GET, "/subjects", None).await {
            Ok(r) => r.json().await.unwrap_or_default(),
            Err(e) => return fail(e),
        };
        let Some(id) = subjects.iter().find(|s| s["name"].as_str() == Some(&subject)).and_then(|s| s["id"].as_i64()) else {
            return fail("과목이 없습니다");
        };
        let p: Value = match self.call(Method::GET, &format!("/progress?subject={id}"), None).await {
            Ok(r) => r.json().await.unwrap_or_default(),
            Err(e) => return fail(e),
        };
        let list = p["concepts"].as_array().cloned().unwrap_or_default();
        if list.is_empty() {
            return ok("아직 개념 기록 없음 (카드·문항에 concept를 붙여 저장하고 풀면 쌓인다)");
        }
        let mut out = String::from("개념 | 문항 틀림/푼 수 | 카드 다시/복습 수 (약한 순)\n");
        for c in list {
            out += &format!(
                "{} | {}/{} | {}/{}\n",
                c["name"].as_str().unwrap_or(""),
                c["wrong_questions"],
                c["questions"],
                c["again_cards"],
                c["cards"]
            );
        }
        ok(out)
    }

    #[tool(description = "과목 용어집 (한 줄에 용어 하나, '# claude'는 Claude가 추가한 용어).")]
    async fn get_glossary(&self, Parameters(s): Parameters<Subject>) -> R {
        guard!(self.check_subject(&s.subject).await);
        self.get_text(&format!("/glossary/{}", s.subject)).await
    }

    #[tool(description = "교정 중 발견한 전공 용어를 과목 용어집에 추가 (이미 있는 용어는 건너뜀).")]
    async fn add_glossary_terms(&self, Parameters(a): Parameters<AddTerms>) -> R {
        guard!(self.check_subject(&a.subject).await);
        match self.call(Method::POST, &format!("/glossary/{}", a.subject), Some(json!({ "terms": a.terms }))).await {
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
