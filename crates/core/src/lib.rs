// lecnote 데이터 폴더, SQLite 스토어, 단계별 결과 캐시(blake3 키)

pub mod correct;
pub mod fsrs;

use rusqlite::{Connection, params};
pub use rusqlite::{Error as DbError, ErrorCode as DbErrorCode, OptionalExtension};
use serde::{Serialize, de::DeserializeOwned};
use std::path::{Path, PathBuf};

/// 데이터 폴더: `LECNOTE_HOME` 또는 `%APPDATA%\lecnote`
pub fn home() -> PathBuf {
    std::env::var_os("LECNOTE_HOME").map(PathBuf::from).unwrap_or_else(|| {
        PathBuf::from(std::env::var_os("APPDATA").expect("APPDATA 없음")).join("lecnote")
    })
}

/// 파일 내용 해시 (hex). 1GB 미만 강의 영상은 mmap + rayon으로 1초 안쪽.
pub fn file_hash(p: &Path) -> std::io::Result<String> {
    let mut h = blake3::Hasher::new();
    h.update_mmap_rayon(p)?;
    Ok(h.finalize().to_hex().to_string())
}

/// 단계 캐시 키: 입력 해시 + 그 단계에 영향을 주는 설정값들. 구분자로 0바이트를 넣어 "ab"+"c" ≠ "a"+"bc".
pub fn key(parts: &[&str]) -> String {
    let mut h = blake3::Hasher::new();
    for p in parts {
        h.update(p.as_bytes());
        h.update(&[0]);
    }
    h.finalize().to_hex()[..32].to_string()
}

/// `<dir>/<stage>-<key>.json` 파일 캐시. 설정이 바뀐 단계만 키가 달라져 다시 실행된다.
pub struct Cache {
    pub dir: PathBuf,
}

impl Cache {
    fn path(&self, stage: &str, key: &str) -> PathBuf {
        self.dir.join(format!("{stage}-{key}.json"))
    }

    pub fn get<T: DeserializeOwned>(&self, stage: &str, key: &str) -> Option<T> {
        let b = std::fs::read(self.path(stage, key)).ok()?;
        serde_json::from_slice(&b).ok()
    }

    /// 임시 파일에 쓰고 rename → 중간에 죽어도 반쯤 쓴 캐시가 남지 않는다.
    pub fn put<T: Serialize>(&self, stage: &str, key: &str, v: &T) -> std::io::Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        let (p, tmp) = (self.path(stage, key), self.dir.join(format!("{stage}-{key}.tmp")));
        std::fs::write(&tmp, serde_json::to_vec(v)?)?;
        std::fs::rename(tmp, p)
    }
}

const SCHEMA: &str = "
-- 과목: 사용자가 직접 만든다. 이름은 용어집 파일 이름과 MCP 범위(subject:<이름>)로도 쓰인다.
CREATE TABLE IF NOT EXISTS subjects (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, new_per_day INTEGER, reviews_per_day INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')));
CREATE TABLE IF NOT EXISTS lectures (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, media_path TEXT NOT NULL, media_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL, status TEXT NOT NULL, subject TEXT, duration_s REAL,
  subject_id INTEGER REFERENCES subjects(id), no INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')));
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY, lecture_id INTEGER NOT NULL REFERENCES lectures(id), status TEXT NOT NULL,
  error TEXT, spec TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS segments (
  lecture_id INTEGER NOT NULL REFERENCES lectures(id), idx INTEGER NOT NULL, start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL, raw_text TEXT NOT NULL, words_json TEXT NOT NULL, slide_idx INTEGER,
  PRIMARY KEY (lecture_id, idx));
CREATE TABLE IF NOT EXISTS slides (
  lecture_id INTEGER NOT NULL REFERENCES lectures(id), idx INTEGER NOT NULL, start_s REAL NOT NULL, end_s REAL NOT NULL,
  image TEXT, pdf TEXT, page INTEGER, score REAL, text TEXT, PRIMARY KEY (lecture_id, idx));
-- 교정본은 원문을 덮어쓰지 않고 버전으로 쌓는다 (PROMPT 3.4, 7장)
CREATE TABLE IF NOT EXISTS corrections (
  lecture_id INTEGER NOT NULL REFERENCES lectures(id), slide_idx INTEGER NOT NULL, version INTEGER NOT NULL,
  author TEXT NOT NULL, text TEXT NOT NULL, edits_json TEXT NOT NULL, summary TEXT, title TEXT, notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (lecture_id, slide_idx, version));
-- 학습 대화: 과목 범위(lecture_id NULL) 또는 회차 범위. claude_sid로 Claude Code 세션을 이어 간다 (PROMPT 10.2)
CREATE TABLE IF NOT EXISTS chats (
  id INTEGER PRIMARY KEY, subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  lecture_id INTEGER REFERENCES lectures(id) ON DELETE SET NULL, title TEXT NOT NULL DEFAULT '', claude_sid TEXT NOT NULL,
  started INTEGER NOT NULL DEFAULT 0, tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')), last_active_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')));
-- role: user | assistant | tool | error. tool은 meta에 {name, input, ok}
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE, role TEXT NOT NULL,
  text TEXT NOT NULL, meta TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')));
-- 암기 카드: kind qa(앞/뒤) | cloze(앞면에 {{답}} 빈칸). 시각은 유닉스 초. stability NULL = 아직 한 번도 안 본 카드
CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY, subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  lecture_id INTEGER REFERENCES lectures(id) ON DELETE SET NULL, slide_no INTEGER,
  kind TEXT NOT NULL, front TEXT NOT NULL, back TEXT NOT NULL DEFAULT '', author TEXT NOT NULL,
  due INTEGER NOT NULL, stability REAL, difficulty REAL, reps INTEGER NOT NULL DEFAULT 0, lapses INTEGER NOT NULL DEFAULT 0,
  last_review INTEGER, created_at INTEGER NOT NULL, concept TEXT, UNIQUE (subject_id, front));
-- 복습 기록 (나중에 진도 화면·가중치 조정에 쓴다)
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY, card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE, rating INTEGER NOT NULL,
  at INTEGER NOT NULL, elapsed INTEGER NOT NULL, stability REAL NOT NULL, difficulty REAL NOT NULL, prev TEXT);
-- 퀴즈: Claude가 만든 문항 묶음. kind mcq(choices JSON, answer = 정답 번호 1부터) | short(answer = 모범 답안, 스스로 채점)
CREATE TABLE IF NOT EXISTS quizzes (
  id INTEGER PRIMARY KEY, subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  lecture_id INTEGER REFERENCES lectures(id) ON DELETE SET NULL, title TEXT NOT NULL, author TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY, quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE, idx INTEGER NOT NULL,
  kind TEXT NOT NULL, level TEXT, stem TEXT NOT NULL, choices TEXT, answer TEXT NOT NULL, explanation TEXT NOT NULL,
  lecture_id INTEGER REFERENCES lectures(id) ON DELETE SET NULL, slide_no INTEGER, concept TEXT);
-- Canvas에서 가져온 것: 공지(announcement)·과제/퀴즈(assignment)·파일(file)·강의계획서(syllabus). 본문은 HTML을 글자로 바꾼 것
CREATE TABLE IF NOT EXISTS canvas_items (
  subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE, kind TEXT NOT NULL, canvas_id INTEGER NOT NULL,
  title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', at TEXT, due_at TEXT, url TEXT, size INTEGER, local_path TEXT,
  PRIMARY KEY (subject_id, kind, canvas_id));
-- 시험(중간·기말·퀴즈): 범위 = 회차 id 목록(JSON). 범위 학습 자료·카드·문항의 기준
CREATE TABLE IF NOT EXISTS exams (
  id INTEGER PRIMARY KEY, subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  name TEXT NOT NULL, date TEXT, lectures TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL);
-- 슬라이드 정리본: 교정본(말 그대로)을 Claude가 핵심 불릿으로 다시 쓴 것. 리더의 기본 보기. 다시 만들면 덮어쓴다
CREATE TABLE IF NOT EXISTS slide_digests (
  lecture_id INTEGER NOT NULL REFERENCES lectures(id) ON DELETE CASCADE, slide_no INTEGER NOT NULL,
  body TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (lecture_id, slide_no));
-- 학습 노트: kind summary(개념 단위 요약) | map(Mermaid 개념도). 본문은 마크다운. Claude가 만들고 앱은 읽기·삭제만
-- 과목 자료: 사용자가 직접 넣은 파일 (사본은 데이터 폴더 materials/<과목>)
CREATE TABLE IF NOT EXISTS materials (
  id INTEGER PRIMARY KEY, subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  title TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL, added_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')));
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY, subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  lecture_id INTEGER REFERENCES lectures(id) ON DELETE SET NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
  author TEXT NOT NULL, created_at INTEGER NOT NULL);
-- 풀이 기록. 문항의 마지막 기록이 틀림이면 \"틀린 문항\"
CREATE TABLE IF NOT EXISTS attempts (
  id INTEGER PRIMARY KEY, question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  at INTEGER NOT NULL, correct INTEGER NOT NULL, response TEXT);
";

pub struct Store {
    pub conn: Connection,
}

/// SQLITE_BUSY면 50ms 쉬고 다시, 최대 100번(5초).
fn retry_busy<T>(mut f: impl FnMut() -> rusqlite::Result<T>) -> rusqlite::Result<T> {
    for _ in 0..100 {
        match f() {
            Err(rusqlite::Error::SqliteFailure(e, _)) if e.code == rusqlite::ErrorCode::DatabaseBusy => {
                std::thread::sleep(std::time::Duration::from_millis(50))
            }
            r => return r,
        }
    }
    f()
}

pub struct SegmentRow {
    pub start_ms: i64,
    pub end_ms: i64,
    pub raw_text: String,
    pub words_json: String,
    pub slide_idx: Option<i64>,
}

pub struct SlideRow {
    pub start_s: f64,
    pub end_s: f64,
    pub image: Option<String>,
    pub pdf: Option<String>,
    pub page: Option<i64>,
    pub score: Option<f64>,
    /// 매칭된 PDF 쪽 텍스트 (교정 근거)
    pub text: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct LectureInfo {
    pub id: i64,
    pub title: String,
    pub kind: String,
    pub status: String,
    pub subject: Option<String>,
    pub slides: i64,
    pub corrected: i64,
    pub duration_s: Option<f64>,
    pub created_at: String,
    /// 가장 최근 처리 작업 (처리 중 화면으로 이동할 때)
    pub last_job: Option<i64>,
    pub subject_id: Option<i64>,
    /// 과목 안 회차 번호 (1부터)
    pub no: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct ChatInfo {
    pub id: i64,
    pub subject_id: i64,
    pub lecture_id: Option<i64>,
    /// 회차 범위면 회차 제목
    pub lecture_title: Option<String>,
    pub title: String,
    pub claude_sid: String,
    /// Claude Code 세션이 이미 만들어졌는지 (다음 실행은 --resume)
    pub started: bool,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub last_active_at: String,
    /// 웹 검색·웹 읽기 허용 (학습 자료 만들기 대화만)
    pub web: bool,
}

#[derive(Debug, Serialize)]
pub struct Message {
    pub id: i64,
    pub role: String,
    pub text: String,
    pub meta: Option<serde_json::Value>,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
pub struct SubjectInfo {
    pub id: i64,
    pub name: String,
    pub lectures: i64,
    pub cards: i64,
    /// 오늘(로컬 자정 전까지) 복습할 카드 수 (하루 한도 적용)
    pub due: i64,
    pub created_at: String,
    /// 하루 새 카드 / 하루 복습 한도. None = 제한 없음
    pub new_per_day: Option<i64>,
    pub reviews_per_day: Option<i64>,
    /// 연결된 Canvas 과목 id, 마지막 동기화 시각(현지)
    pub canvas_course: Option<i64>,
    pub canvas_synced: Option<String>,
}

pub struct NewCard {
    pub kind: String,
    pub front: String,
    pub back: String,
    pub lecture_id: Option<i64>,
    pub slide_no: Option<i64>,
    /// 개념 이름 (약한 개념 집계용, 선택)
    pub concept: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Card {
    pub id: i64,
    pub subject_id: i64,
    pub lecture_id: Option<i64>,
    /// 회차 번호 (회차가 지워졌거나 없으면 None)
    pub lecture_no: Option<i64>,
    pub slide_no: Option<i64>,
    pub kind: String,
    pub front: String,
    pub back: String,
    pub author: String,
    pub due: i64,
    pub stability: Option<f64>,
    pub difficulty: Option<f64>,
    pub reps: i64,
    pub lapses: i64,
    pub last_review: Option<i64>,
    pub concept: Option<String>,
}

impl Card {
    pub fn memory(&self) -> Option<fsrs::Memory> {
        Some(fsrs::Memory { stability: self.stability?, difficulty: self.difficulty? })
    }

    /// 평가 1~4를 누르면 각각 몇 초 뒤 다시 나오는지 (버튼에 표시). cap = 시험 전날 0시(있으면 그때까지로 당김)
    pub fn preview(&self, now: i64, cap: Option<i64>) -> [i64; 4] {
        let elapsed = self.last_review.map_or(0, |t| now - t);
        [1, 2, 3, 4].map(|g| capped(now, fsrs::schedule(self.memory(), elapsed, g).1, cap))
    }
}

/// 다음 복습이 시험 전날 0시를 넘으면 그때로 당긴다 (전날에 한 번 더 보게)
fn capped(now: i64, secs: i64, cap: Option<i64>) -> i64 {
    cap.filter(|&c| c > now).map_or(secs, |c| secs.min(c - now))
}

/// 시험 날짜("YYYY-MM-DD", 현지) 전날 0시의 유닉스 초 (SQL 조각, ?는 날짜 식)
const EXAM_EVE: &str = "CAST(strftime('%s', e.date, '-1 day', 'utc') AS INTEGER)";

const CARD_COLS: &str = "SELECT c.id, c.subject_id, c.lecture_id, l.no, c.slide_no, c.kind, c.front, c.back, c.author, c.due,
    c.stability, c.difficulty, c.reps, c.lapses, c.last_review, c.concept FROM cards c LEFT JOIN lectures l ON l.id = c.lecture_id";

fn card_row(r: &rusqlite::Row) -> rusqlite::Result<Card> {
    Ok(Card {
        id: r.get(0)?,
        subject_id: r.get(1)?,
        lecture_id: r.get(2)?,
        lecture_no: r.get(3)?,
        slide_no: r.get(4)?,
        kind: r.get(5)?,
        front: r.get(6)?,
        back: r.get(7)?,
        author: r.get(8)?,
        due: r.get(9)?,
        stability: r.get(10)?,
        difficulty: r.get(11)?,
        reps: r.get(12)?,
        lapses: r.get(13)?,
        last_review: r.get(14)?,
        concept: r.get(15)?,
    })
}

pub struct NewQuestion {
    pub kind: String,
    pub level: Option<String>,
    pub stem: String,
    pub choices: Vec<String>,
    pub answer: String,
    pub explanation: String,
    pub lecture_id: Option<i64>,
    pub slide_no: Option<i64>,
    pub concept: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct QuizInfo {
    pub id: i64,
    pub lecture_id: Option<i64>,
    pub lecture_no: Option<i64>,
    pub title: String,
    pub author: String,
    pub created_at: i64,
    pub questions: i64,
    /// 한 번이라도 푼 문항 수 / 마지막 풀이가 맞은 문항 수
    pub attempted: i64,
    pub correct: i64,
}

#[derive(Debug, Serialize)]
pub struct Question {
    pub id: i64,
    pub quiz_id: i64,
    pub kind: String,
    pub level: Option<String>,
    pub stem: String,
    pub choices: Vec<String>,
    pub answer: String,
    pub explanation: String,
    pub lecture_id: Option<i64>,
    pub lecture_no: Option<i64>,
    pub slide_no: Option<i64>,
    /// 마지막 풀이 결과 (안 풀었으면 None)
    pub last_correct: Option<bool>,
    pub concept: Option<String>,
}

/// 틀린 문항에서 빠지려면 마지막으로 틀린 뒤 이만큼 지나 맞혀야 한다
pub const WRONG_CLEAR_SECS: i64 = 12 * 3600;

/// 문항 + 마지막 풀이 결과
const QUESTION_COLS: &str = "SELECT q.id, q.quiz_id, q.kind, q.level, q.stem, q.choices, q.answer, q.explanation, q.lecture_id, l.no, q.slide_no,
    (SELECT a.correct FROM attempts a WHERE a.question_id = q.id ORDER BY a.id DESC LIMIT 1), q.concept
    FROM questions q LEFT JOIN lectures l ON l.id = q.lecture_id";

fn question_row(r: &rusqlite::Row) -> rusqlite::Result<Question> {
    let choices: Option<String> = r.get(5)?;
    Ok(Question {
        id: r.get(0)?,
        quiz_id: r.get(1)?,
        kind: r.get(2)?,
        level: r.get(3)?,
        stem: r.get(4)?,
        choices: choices.and_then(|c| serde_json::from_str(&c).ok()).unwrap_or_default(),
        answer: r.get(6)?,
        explanation: r.get(7)?,
        lecture_id: r.get(8)?,
        lecture_no: r.get(9)?,
        slide_no: r.get(10)?,
        last_correct: r.get(11)?,
        concept: r.get(12)?,
    })
}

/// 개념 이름 정리: 앞뒤·연속 공백, 30자까지, 비면 None (같은 개념이 다른 이름으로 갈리지 않게)
fn concept_name(c: &Option<String>) -> Option<String> {
    let s = c.as_deref()?.split_whitespace().collect::<Vec<_>>().join(" ");
    (!s.is_empty()).then(|| s.chars().take(30).collect())
}

/// 개념별 최근 결과: 문항은 마지막 풀이, 카드는 마지막 평가 기준
#[derive(Debug, Serialize, PartialEq)]
pub struct ConceptStat {
    pub name: String,
    /// 풀어 본 문항 / 그중 마지막 풀이가 틀린 문항
    pub questions: i64,
    pub wrong_questions: i64,
    /// 복습한 카드 / 그중 마지막 평가가 "다시"인 카드
    pub cards: i64,
    pub again_cards: i64,
}

#[derive(Debug, Serialize)]
pub struct LectureProgress {
    pub id: i64,
    pub no: Option<i64>,
    pub title: String,
    pub slides: i64,
    pub corrected: i64,
    pub cards: i64,
    pub questions: i64,
    pub attempted: i64,
    pub correct: i64,
}

#[derive(Debug, Serialize)]
pub struct Progress {
    pub cards: i64,
    /// 오늘 복습할 카드 (= upcoming_7d[0])
    pub due: i64,
    /// 앞으로 7일 복습 예정 카드 수. 0칸 = 오늘(밀린 카드 포함), 6칸 = 6일 뒤
    pub upcoming_7d: Vec<i64>,
    /// 전체 문항 / 푼 문항 / 처음 풀 때 맞힌 문항
    pub questions: i64,
    pub attempted: i64,
    pub correct: i64,
    pub lectures: Vec<LectureProgress>,
    /// 약한 순 ((틀림+1)/(전체+2) 높은 것 먼저)
    pub concepts: Vec<ConceptStat>,
}

/// Canvas에서 가져온 항목 하나 (공지·과제/퀴즈·파일·강의계획서)
#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct CanvasItem {
    pub kind: String,
    pub canvas_id: i64,
    pub title: String,
    /// HTML을 글자로 바꾼 본문
    pub body: String,
    /// 게시·수정 시각 / 마감 (Canvas ISO 문자열 그대로)
    pub at: Option<String>,
    pub due_at: Option<String>,
    /// 파일 받기 주소 (앱·MCP 응답에는 넣지 않는다)
    #[serde(skip)]
    pub url: Option<String>,
    pub size: Option<i64>,
    /// 받은 파일 경로
    pub local_path: Option<String>,
}

/// 과목 자료 한 개 (사용자가 넣은 파일). added_at은 현지 시각
#[derive(Debug, Serialize)]
pub struct Material {
    pub id: i64,
    pub subject_id: i64,
    pub title: String,
    pub path: String,
    pub size: i64,
    pub added_at: String,
}

fn material_row(r: &rusqlite::Row) -> rusqlite::Result<Material> {
    Ok(Material { id: r.get(0)?, subject_id: r.get(1)?, title: r.get(2)?, path: r.get(3)?, size: r.get(4)?, added_at: r.get(5)? })
}

/// 대기열 한 줄. status: running | queued
#[derive(Debug, Serialize)]
pub struct QueueRow {
    pub id: i64,
    pub lecture_id: i64,
    pub title: String,
    pub status: String,
}

/// 끝난 처리 작업 한 줄. status: done | error | cancelled
#[derive(Debug, Serialize)]
pub struct JobRow {
    pub id: i64,
    pub lecture_id: i64,
    pub title: String,
    pub status: String,
    pub error: Option<String>,
    /// 끝난 시각 (DB 현지 아님: UTC "YYYY-MM-DD HH:MM:SS")
    pub updated_at: String,
}

/// 대시보드 최근 공지 한 줄
#[derive(Debug, Serialize)]
pub struct Announcement {
    pub subject_id: i64,
    pub subject: String,
    pub canvas_id: i64,
    pub title: String,
    pub preview: String,
    pub at: Option<String>,
}

/// 캘린더 한 칸: kind exam(at = "YYYY-MM-DD" 현지) | assignment·event(at = Canvas ISO, UTC)
#[derive(Debug, Serialize)]
pub struct CalEvent {
    pub subject_id: i64,
    pub subject: String,
    pub kind: String,
    pub title: String,
    pub at: String,
    /// 시험 id 또는 Canvas id
    pub id: i64,
}

#[derive(Debug, Serialize)]
pub struct Exam {
    pub id: i64,
    pub subject_id: i64,
    pub name: String,
    /// "YYYY-MM-DD" (없으면 날짜 미정)
    pub date: Option<String>,
    /// 범위 회차 id
    pub lectures: Vec<i64>,
    /// 범위 안 카드 수 / 문항 수 / 이 시험의 학습 자료 수
    pub cards: i64,
    pub questions: i64,
    pub guides: i64,
}

#[derive(Debug, Serialize)]
pub struct Note {
    pub id: i64,
    pub subject_id: i64,
    pub lecture_id: Option<i64>,
    pub lecture_no: Option<i64>,
    pub kind: String,
    pub title: String,
    pub body: String,
    pub author: String,
    pub created_at: i64,
    /// 시험 대비 학습 자료면 그 시험
    pub exam_id: Option<i64>,
}

const NOTE_COLS: &str = "SELECT n.id, n.subject_id, n.lecture_id, l.no, n.kind, n.title, n.body, n.author, n.created_at, n.exam_id
    FROM notes n LEFT JOIN lectures l ON l.id = n.lecture_id";

fn note_row(r: &rusqlite::Row) -> rusqlite::Result<Note> {
    Ok(Note {
        id: r.get(0)?,
        subject_id: r.get(1)?,
        lecture_id: r.get(2)?,
        lecture_no: r.get(3)?,
        kind: r.get(4)?,
        title: r.get(5)?,
        body: r.get(6)?,
        author: r.get(7)?,
        created_at: r.get(8)?,
        exam_id: r.get(9)?,
    })
}

pub fn unix_now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64)
}

/// 다음 로컬 자정(유닉스 초). "오늘 복습할 카드"의 경계
fn day_end(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row("SELECT CAST(strftime('%s', 'now', 'localtime', 'start of day', '+1 day', 'utc') AS INTEGER)", [], |r| r.get(0))
}

/// 슬라이드 1장 + 그 구간 발화 + 최신 교정본
#[derive(Debug)]
pub struct SlideView {
    pub no: i64,
    pub start_s: f64,
    pub end_s: f64,
    pub image: Option<String>,
    pub page: Option<(String, i64)>,
    pub text: Option<String>,
    /// 발화 순서대로
    pub utterances: Vec<Utt>,
    /// 최신 교정본
    pub corrected: Option<Corrected>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Utt {
    pub start_ms: i64,
    pub end_ms: i64,
    pub raw: String,
    /// 단어별 확률 json (stt::Word 배열)
    pub words_json: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Corrected {
    pub text: String,
    pub title: Option<String>,
    pub version: i64,
    pub summary: Option<String>,
    pub notes: Option<String>,
}

impl Store {
    /// WAL: daemon이 쓰는 동안 MCP/UI가 읽어도 막히지 않는다.
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        // daemon 작업 스레드, HTTP 핸들러, MCP/UI가 같은 파일을 동시에 연다. 잠겨 있으면 바로 실패하지 말고 기다린다.
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        // WAL 전환/테이블 생성은 읽기→쓰기 잠금 승격이라 여러 연결이 동시에 하면 SQLite가 교착을 피하려고
        // busy handler 없이 즉시 BUSY를 돌려준다. 그래서 이 두 단계만 짧게 재시도한다.
        retry_busy(|| conn.pragma_update(None, "journal_mode", "WAL"))?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        retry_busy(|| conn.execute_batch(SCHEMA))?;
        // 예전 버전 DB에는 CREATE TABLE IF NOT EXISTS가 새 열을 안 넣어 준다 → 없는 열만 추가
        for (table, col, decl) in
            [("lectures", "subject", "TEXT"), ("lectures", "duration_s", "REAL"), ("slides", "text", "TEXT"), ("jobs", "spec", "TEXT"), ("jobs", "prio", "INTEGER"),
             ("lectures", "subject_id", "INTEGER REFERENCES subjects(id)"), ("lectures", "no", "INTEGER"), ("reviews", "prev", "TEXT"), ("cards", "concept", "TEXT"), ("questions", "concept", "TEXT"), ("subjects", "new_per_day", "INTEGER"), ("subjects", "reviews_per_day", "INTEGER"), ("chats", "web", "INTEGER NOT NULL DEFAULT 0"), ("notes", "exam_id", "INTEGER"), ("subjects", "canvas_course", "INTEGER"), ("subjects", "canvas_synced", "TEXT")]
        {
            let has: bool = conn.query_row(
                &format!("SELECT COUNT(*) > 0 FROM pragma_table_info('{table}') WHERE name = ?1"),
                [col],
                |r| r.get(0),
            )?;
            if !has {
                // 여러 연결이 동시에 열면 다른 쪽이 먼저 추가했을 수 있다 → "duplicate column"은 성공으로 본다
                match retry_busy(|| conn.execute(&format!("ALTER TABLE {table} ADD COLUMN {col} {decl}"), [])) {
                    Err(e) if e.to_string().contains("duplicate column") => {}
                    r => {
                        r?;
                    }
                }
            }
        }
        // 예전 DB: 강의의 과목 문자열 → 과목 테이블 + 회차 번호(추가한 순서)
        let legacy: Vec<(i64, String)> = conn
            .prepare("SELECT id, subject FROM lectures WHERE subject_id IS NULL AND subject IS NOT NULL AND subject != '' ORDER BY id")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<_, _>>()?;
        let s = Self { conn };
        for (id, name) in legacy {
            retry_busy(|| s.set_subject(id, Some(&name)))?;
        }
        Ok(s)
    }

    /// 이름으로 과목 id. 없으면 만든다.
    pub fn ensure_subject(&self, name: &str) -> rusqlite::Result<i64> {
        self.conn.execute("INSERT OR IGNORE INTO subjects (name) VALUES (?1)", [name])?;
        self.conn.query_row("SELECT id FROM subjects WHERE name = ?1", [name], |r| r.get(0))
    }

    /// 과목 + 회차 수, 만든 순서
    pub fn list_subjects(&self) -> rusqlite::Result<Vec<SubjectInfo>> {
        let mut st = self.conn.prepare(
            "SELECT s.id, s.name, (SELECT COUNT(*) FROM lectures l WHERE l.subject_id = s.id), s.created_at,
               (SELECT COUNT(*) FROM cards c WHERE c.subject_id = s.id), s.new_per_day, s.reviews_per_day, s.canvas_course, s.canvas_synced
             FROM subjects s ORDER BY s.id",
        )?;
        let mut list: Vec<SubjectInfo> = st
            .query_map([], |r| {
                Ok(SubjectInfo {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    lectures: r.get(2)?,
                    created_at: r.get(3)?,
                    cards: r.get(4)?,
                    due: 0,
                    new_per_day: r.get(5)?,
                    reviews_per_day: r.get(6)?,
                    canvas_course: r.get(7)?,
                    canvas_synced: r.get(8)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        for s in &mut list {
            s.due = self.cards(s.id, true)?.len() as i64;
        }
        Ok(list)
    }

    /// 하루 새 카드·복습 한도 (None = 제한 없음)
    pub fn set_limits(&self, subject: i64, new_per_day: Option<i64>, reviews_per_day: Option<i64>) -> rusqlite::Result<()> {
        self.conn
            .execute("UPDATE subjects SET new_per_day = ?2, reviews_per_day = ?3 WHERE id = ?1", params![subject, new_per_day, reviews_per_day])
            .map(|_| ())
    }

    pub fn add_chat(&self, subject: i64, lecture: Option<i64>, title: &str, claude_sid: &str) -> rusqlite::Result<i64> {
        self.conn.execute(
            "INSERT INTO chats (subject_id, lecture_id, title, claude_sid) VALUES (?1, ?2, ?3, ?4)",
            params![subject, lecture, title, claude_sid],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// 과목의 대화들 (최근 대화 먼저). `id`를 주면 그 대화 하나
    pub fn chats(&self, subject: Option<i64>, id: Option<i64>) -> rusqlite::Result<Vec<ChatInfo>> {
        let mut st = self.conn.prepare(
            "SELECT c.id, c.subject_id, c.lecture_id, l.title, c.title, c.claude_sid, c.started, c.tokens_in, c.tokens_out, c.last_active_at, c.web
             FROM chats c LEFT JOIN lectures l ON l.id = c.lecture_id
             WHERE (?1 IS NULL OR c.subject_id = ?1) AND (?2 IS NULL OR c.id = ?2)
             ORDER BY c.last_active_at DESC, c.id DESC",
        )?;
        st.query_map(params![subject, id], |r| {
            Ok(ChatInfo {
                id: r.get(0)?,
                subject_id: r.get(1)?,
                lecture_id: r.get(2)?,
                lecture_title: r.get(3)?,
                title: r.get(4)?,
                claude_sid: r.get(5)?,
                started: r.get(6)?,
                tokens_in: r.get(7)?,
                tokens_out: r.get(8)?,
                last_active_at: r.get(9)?,
                web: r.get(10)?,
            })
        })?
        .collect()
    }

    /// 웹 검색 허용 대화로 표시 (학습 자료 만들기). 프로세스를 새로 띄울 때 반영된다
    pub fn set_chat_web(&self, id: i64, web: bool) -> rusqlite::Result<()> {
        self.conn.execute("UPDATE chats SET web = ?2 WHERE id = ?1", params![id, web]).map(|_| ())
    }

    pub fn set_chat_title(&self, id: i64, title: &str) -> rusqlite::Result<()> {
        self.conn.execute("UPDATE chats SET title = ?1 WHERE id = ?2", params![title, id]).map(|_| ())
    }

    pub fn delete_chat(&self, id: i64) -> rusqlite::Result<()> {
        self.conn.execute("DELETE FROM chats WHERE id = ?1", [id]).map(|_| ())
    }

    /// 메시지 저장 + 대화 최근 시각 갱신. 첫 Claude 응답이 오면 started = 1
    pub fn add_message(&self, chat: i64, role: &str, text: &str, meta: Option<&serde_json::Value>) -> rusqlite::Result<i64> {
        self.conn.execute(
            "INSERT INTO messages (chat_id, role, text, meta) VALUES (?1, ?2, ?3, ?4)",
            params![chat, role, text, meta.map(|m| m.to_string())],
        )?;
        let id = self.conn.last_insert_rowid();
        self.conn.execute(
            "UPDATE chats SET last_active_at = datetime('now', 'localtime'), started = started OR ?2 != 'user' WHERE id = ?1",
            params![chat, role],
        )?;
        Ok(id)
    }

    pub fn add_chat_tokens(&self, chat: i64, input: i64, output: i64) -> rusqlite::Result<()> {
        self.conn
            .execute("UPDATE chats SET tokens_in = tokens_in + ?2, tokens_out = tokens_out + ?3 WHERE id = ?1", params![chat, input, output])
            .map(|_| ())
    }

    pub fn messages(&self, chat: i64) -> rusqlite::Result<Vec<Message>> {
        self.conn
            .prepare("SELECT id, role, text, meta, created_at FROM messages WHERE chat_id = ?1 ORDER BY id")?
            .query_map([chat], |r| {
                let meta: Option<String> = r.get(3)?;
                Ok(Message { id: r.get(0)?, role: r.get(1)?, text: r.get(2)?, meta: meta.and_then(|m| serde_json::from_str(&m).ok()), created_at: r.get(4)? })
            })?
            .collect()
    }

    /// 카드 여러 장 추가. 같은 과목에 앞면이 같은 카드가 있으면 건너뛴다. 추가한 id들
    pub fn add_cards(&self, subject: i64, author: &str, cards: &[NewCard]) -> rusqlite::Result<Vec<i64>> {
        let now = unix_now();
        let mut ids = Vec::new();
        for c in cards {
            let n = self.conn.execute(
                "INSERT OR IGNORE INTO cards (subject_id, lecture_id, slide_no, kind, front, back, author, due, created_at, concept)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9)",
                params![subject, c.lecture_id, c.slide_no, c.kind, c.front.trim(), c.back.trim(), author, now, concept_name(&c.concept)],
            )?;
            if n > 0 {
                ids.push(self.conn.last_insert_rowid());
            }
        }
        Ok(ids)
    }

    /// 과목의 카드. `due_only`면 오늘 복습할 카드만 (복습 시각 순, 하루 한도 적용), 아니면 만든 순서
    pub fn cards(&self, subject: i64, due_only: bool) -> rusqlite::Result<Vec<Card>> {
        let until = if due_only { day_end(&self.conn)? } else { i64::MAX };
        let order = if due_only { "c.due, c.id" } else { "c.id" };
        let all: Vec<Card> = self
            .conn
            .prepare(&format!("{CARD_COLS} WHERE c.subject_id = ?1 AND c.due < ?2 ORDER BY {order}"))?
            .query_map(params![subject, until], card_row)?
            .collect::<rusqlite::Result<_>>()?;
        if !due_only {
            return Ok(all);
        }
        let (new_limit, review_limit): (Option<i64>, Option<i64>) =
            self.conn.query_row("SELECT new_per_day, reviews_per_day FROM subjects WHERE id = ?1", [subject], |r| Ok((r.get(0)?, r.get(1)?))).optional()?.unwrap_or_default();
        if new_limit.is_none() && review_limit.is_none() {
            return Ok(all);
        }
        // 오늘 이미 쓴 몫: 오늘 처음 본 카드 수 / 오늘 복습한(전부터 있던) 카드 수
        let today = until - 86_400;
        let (new_done, review_done): (i64, i64) = self.conn.query_row(
            "SELECT COALESCE(SUM(first >= ?2), 0), COALESCE(SUM(first < ?2 AND last >= ?2), 0)
             FROM (SELECT MIN(r.at) AS first, MAX(r.at) AS last FROM reviews r JOIN cards c ON c.id = r.card_id
                   WHERE c.subject_id = ?1 GROUP BY r.card_id)",
            params![subject, today],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let mut new_left = new_limit.map_or(i64::MAX, |n| n - new_done);
        let mut review_left = review_limit.map_or(i64::MAX, |n| n - review_done);
        Ok(all
            .into_iter()
            .filter(|c| {
                // 오늘 이미 본 카드("다시" 뒤 10분 등)는 한도와 상관없이 끝까지
                if c.last_review.is_some_and(|t| t >= today) {
                    return true;
                }
                let left = if c.reps == 0 { &mut new_left } else { &mut review_left };
                if *left > 0 {
                    *left -= 1;
                    true
                } else {
                    false
                }
            })
            .collect())
    }

    pub fn card(&self, id: i64) -> rusqlite::Result<Option<Card>> {
        self.conn.query_row(&format!("{CARD_COLS} WHERE c.id = ?1"), [id], card_row).optional()
    }

    /// 앞/뒷면 고치기. 같은 과목에 같은 앞면이 있으면 UNIQUE 위반
    pub fn edit_card(&self, id: i64, front: &str, back: &str) -> rusqlite::Result<()> {
        self.conn.execute("UPDATE cards SET front = ?2, back = ?3 WHERE id = ?1", params![id, front.trim(), back.trim()]).map(|_| ())
    }

    pub fn delete_card(&self, id: i64) -> rusqlite::Result<()> {
        self.conn.execute("DELETE FROM cards WHERE id = ?1", [id]).map(|_| ())
    }

    /// 평가 저장 → 다음 복습 시각(유닉스 초). 없는 카드면 None
    pub fn review_card(&self, id: i64, rating: fsrs::Rating, now: i64) -> rusqlite::Result<Option<i64>> {
        let Some(c) = self.card(id)? else { return Ok(None) };
        let elapsed = c.last_review.map_or(0, |t| now - t);
        let (m, secs) = fsrs::schedule(c.memory(), elapsed, rating);
        let secs = capped(now, secs, self.exam_cap(c.lecture_id, now)?);
        // 틀린 수는 하루 이상 지나 복습할 때 잊은 경우만 (같은 날 "다시"를 거듭 눌러도 한 번도 안 늘어남)
        let lapse = rating == 1 && c.memory().is_some() && elapsed >= 86_400;
        let due = now + secs;
        self.conn.execute(
            "UPDATE cards SET due = ?2, stability = ?3, difficulty = ?4, reps = reps + 1, lapses = lapses + ?5, last_review = ?6
             WHERE id = ?1",
            params![id, due, m.stability, m.difficulty, lapse as i64, now],
        )?;
        // 되돌리기용 평가 전 상태
        let prev = serde_json::json!({ "due": c.due, "stability": c.stability, "difficulty": c.difficulty, "last_review": c.last_review, "lapse": lapse });
        self.conn.execute(
            "INSERT INTO reviews (card_id, rating, at, elapsed, stability, difficulty, prev) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, rating, now, elapsed, m.stability, m.difficulty, prev.to_string()],
        )?;
        Ok(Some(due))
    }

    /// 카드의 마지막 평가를 되돌린다 (평가 전 상태로, 기록도 지움). 되돌릴 기록이 없으면 false
    pub fn undo_review(&self, id: i64) -> rusqlite::Result<bool> {
        let row: Option<(i64, Option<String>)> = self
            .conn
            .query_row("SELECT id, prev FROM reviews WHERE card_id = ?1 ORDER BY id DESC LIMIT 1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        // prev가 없는 예전 기록은 되돌릴 수 없다
        let Some((rid, Some(prev))) = row else { return Ok(false) };
        let Ok(p) = serde_json::from_str::<serde_json::Value>(&prev) else { return Ok(false) };
        self.conn.execute(
            "UPDATE cards SET due = ?2, stability = ?3, difficulty = ?4, last_review = ?5, reps = reps - 1, lapses = lapses - ?6 WHERE id = ?1",
            params![id, p["due"].as_i64(), p["stability"].as_f64(), p["difficulty"].as_f64(), p["last_review"].as_i64(), p["lapse"].as_bool().unwrap_or(false) as i64],
        )?;
        self.conn.execute("DELETE FROM reviews WHERE id = ?1", [rid])?;
        Ok(true)
    }

    /// 퀴즈 하나와 문항들을 한 번에 저장 (중간에 실패하면 아무것도 안 남는다)
    pub fn add_quiz(&mut self, subject: i64, lecture: Option<i64>, title: &str, author: &str, qs: &[NewQuestion]) -> rusqlite::Result<i64> {
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO quizzes (subject_id, lecture_id, title, author, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![subject, lecture, title.trim(), author, unix_now()],
        )?;
        let id = tx.last_insert_rowid();
        for (i, q) in qs.iter().enumerate() {
            let choices = (q.kind == "mcq").then(|| serde_json::to_string(&q.choices).unwrap_or_default());
            tx.execute(
                "INSERT INTO questions (quiz_id, idx, kind, level, stem, choices, answer, explanation, lecture_id, slide_no, concept)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![id, i as i64, q.kind, q.level, q.stem.trim(), choices, q.answer.trim(), q.explanation.trim(), q.lecture_id.or(lecture), q.slide_no, concept_name(&q.concept)],
            )?;
        }
        tx.commit()?;
        Ok(id)
    }

    /// 과목의 퀴즈 (최근 먼저) + 문항 수, 푼 문항 수, 마지막에 맞은 문항 수
    pub fn quizzes(&self, subject: i64) -> rusqlite::Result<Vec<QuizInfo>> {
        self.conn
            .prepare(
                "SELECT z.id, z.lecture_id, l.no, z.title, z.author, z.created_at,
                   (SELECT COUNT(*) FROM questions q WHERE q.quiz_id = z.id),
                   (SELECT COUNT(DISTINCT q.id) FROM questions q JOIN attempts a ON a.question_id = q.id WHERE q.quiz_id = z.id),
                   (SELECT COUNT(*) FROM questions q WHERE q.quiz_id = z.id
                      AND (SELECT a.correct FROM attempts a WHERE a.question_id = q.id ORDER BY a.id DESC LIMIT 1) = 1)
                 FROM quizzes z LEFT JOIN lectures l ON l.id = z.lecture_id WHERE z.subject_id = ?1 ORDER BY z.id DESC",
            )?
            .query_map([subject], |r| {
                Ok(QuizInfo {
                    id: r.get(0)?,
                    lecture_id: r.get(1)?,
                    lecture_no: r.get(2)?,
                    title: r.get(3)?,
                    author: r.get(4)?,
                    created_at: r.get(5)?,
                    questions: r.get(6)?,
                    attempted: r.get(7)?,
                    correct: r.get(8)?,
                })
            })?
            .collect()
    }

    pub fn quiz_subject(&self, quiz: i64) -> rusqlite::Result<Option<i64>> {
        self.conn.query_row("SELECT subject_id FROM quizzes WHERE id = ?1", [quiz], |r| r.get(0)).optional()
    }

    pub fn questions(&self, quiz: i64) -> rusqlite::Result<Vec<Question>> {
        self.conn.prepare(&format!("{QUESTION_COLS} WHERE q.quiz_id = ?1 ORDER BY q.idx"))?.query_map([quiz], question_row)?.collect()
    }

    /// 과목의 틀린 문항들 (퀴즈 순서대로). 틀린 뒤 12시간 넘게 지나 다시 맞혀야 빠진다:
    /// 해설을 본 직후 맞힌 것은 기억이 아니라 방금 본 답이라서 (간격 효과)
    pub fn wrong_questions(&self, subject: i64, concept: Option<&str>) -> rusqlite::Result<Vec<Question>> {
        self.conn
            .prepare(&format!(
                "{QUESTION_COLS} JOIN quizzes z ON z.id = q.quiz_id WHERE z.subject_id = ?1 AND (?3 IS NULL OR q.concept = ?3)
                 AND EXISTS (SELECT 1 FROM attempts a WHERE a.question_id = q.id AND a.correct = 0)
                 AND COALESCE((SELECT MAX(at) FROM attempts a WHERE a.question_id = q.id AND a.correct = 1), 0)
                     < (SELECT MAX(at) FROM attempts a WHERE a.question_id = q.id AND a.correct = 0) + ?2
                 ORDER BY q.quiz_id, q.idx"
            ))?
            .query_map(params![subject, WRONG_CLEAR_SECS, concept], question_row)?
            .collect()
    }

    /// 풀이 기록. `replace`면 그 문항의 마지막 기록을 바꾼다(채점 바꾸기). 없는 문항이면 false
    pub fn add_attempt(&self, question: i64, correct: bool, response: &str, replace: bool, now: i64) -> rusqlite::Result<bool> {
        if replace {
            self.conn.execute("DELETE FROM attempts WHERE id = (SELECT MAX(id) FROM attempts WHERE question_id = ?1)", [question])?;
        }
        let n = self.conn.execute(
            "INSERT INTO attempts (question_id, at, correct, response) SELECT id, ?2, ?3, ?4 FROM questions WHERE id = ?1",
            params![question, now, correct, response],
        )?;
        Ok(n > 0)
    }

    /// 과목 진도: 카드·퀴즈 합계, 앞으로 7일 복습 예정, 회차별, 개념별(약한 순)
    pub fn progress(&self, subject: i64) -> rusqlite::Result<Progress> {
        let c = &self.conn;
        let cards = c.query_row("SELECT COUNT(*) FROM cards WHERE subject_id = ?1", [subject], |r| r.get(0))?;
        // 앞으로 7일 복습 예정: 0칸 = 오늘(밀린 카드 포함), k칸 = k일 뒤 (현지 자정 경계)
        let until = day_end(c)?;
        let mut upcoming_7d = vec![0; 7];
        let mut st = c.prepare("SELECT due FROM cards WHERE subject_id = ?1 AND due < ?2")?;
        for due in st.query_map(params![subject, until + 6 * 86_400], |r| r.get::<_, i64>(0))? {
            let due = due?;
            let k = if due < until { 0 } else { ((due - until) / 86_400 + 1) as usize };
            upcoming_7d[k.min(6)] += 1;
        }
        // 정답률은 처음 풀 때 기준: 다시 풀거나 채점을 바꿔도 부풀지 않는다
        const FIRST: &str = "(SELECT a.correct FROM attempts a WHERE a.question_id = q.id ORDER BY a.id LIMIT 1)";
        let (questions, attempted, correct) = c.query_row(
            &format!("SELECT COUNT(*), COUNT({FIRST}), COALESCE(SUM({FIRST} = 1), 0) FROM questions q JOIN quizzes z ON z.id = q.quiz_id WHERE z.subject_id = ?1"),
            [subject],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let mut lectures = Vec::new();
        for l in self.list_lectures()?.into_iter().filter(|l| l.subject_id == Some(subject)) {
            let (cards, questions, attempted, correct) = c.query_row(
                &format!(
                    "SELECT (SELECT COUNT(*) FROM cards WHERE lecture_id = ?1), COUNT(*), COUNT({FIRST}), COALESCE(SUM({FIRST} = 1), 0)
                     FROM questions q WHERE q.lecture_id = ?1"
                ),
                [l.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )?;
            lectures.push(LectureProgress { id: l.id, no: l.no, title: l.title, slides: l.slides, corrected: l.corrected, cards, questions, attempted, correct });
        }
        lectures.sort_by_key(|l| (l.no.unwrap_or(i64::MAX), l.id));
        // 약함 판정은 "방금 본 답" 효과를 뺀다:
        // 문항 = 틀린 문항 목록과 같은 규칙(12시간 지나 맞혀야 회복), 카드 = 하루 이상 지난 복습의 마지막 평가가 "다시"
        let mut map: std::collections::BTreeMap<String, ConceptStat> = Default::default();
        let mut st = c.prepare(
            "SELECT q.concept, 1,
                    EXISTS (SELECT 1 FROM attempts a WHERE a.question_id = q.id AND a.correct = 0)
                    AND COALESCE((SELECT MAX(at) FROM attempts a WHERE a.question_id = q.id AND a.correct = 1), 0)
                        < (SELECT MAX(at) FROM attempts a WHERE a.question_id = q.id AND a.correct = 0) + ?2
               FROM questions q JOIN quizzes z ON z.id = q.quiz_id
              WHERE z.subject_id = ?1 AND q.concept IS NOT NULL AND EXISTS (SELECT 1 FROM attempts a WHERE a.question_id = q.id)
             UNION ALL
             SELECT c.concept, 0, (SELECT r.rating FROM reviews r WHERE r.card_id = c.id AND r.elapsed >= 86400 ORDER BY r.id DESC LIMIT 1) = 1
               FROM cards c
              WHERE c.subject_id = ?1 AND c.concept IS NOT NULL AND EXISTS (SELECT 1 FROM reviews r WHERE r.card_id = c.id AND r.elapsed >= 86400)",
        )?;
        for row in st.query_map(params![subject, WRONG_CLEAR_SECS], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?, r.get::<_, Option<bool>>(2)?.unwrap_or(false)))
        })? {
            let (name, is_q, bad) = row?;
            let s = map.entry(name.clone()).or_insert(ConceptStat { name, questions: 0, wrong_questions: 0, cards: 0, again_cards: 0 });
            if is_q {
                s.questions += 1;
                s.wrong_questions += bad as i64;
            } else {
                s.cards += 1;
                s.again_cards += bad as i64;
            }
        }
        let mut concepts: Vec<ConceptStat> = map.into_values().collect();
        // 표본이 적으면 덜 확신: (틀림+1)/(전체+2)로 정렬 (1개 틀린 개념이 10개 중 8개 틀린 개념보다 앞서지 않게)
        let score = |s: &ConceptStat| (s.wrong_questions + s.again_cards + 1) as f64 / (s.questions + s.cards + 2) as f64;
        concepts.sort_by(|a, b| score(b).total_cmp(&score(a)).then_with(|| a.name.cmp(&b.name)));
        // 오늘 칸은 하루 한도를 적용한 수 (복습 화면에 실제로 나오는 수와 같게)
        upcoming_7d[0] = self.cards(subject, true)?.len() as i64;
        Ok(Progress { cards, due: upcoming_7d[0], upcoming_7d, questions, attempted, correct, lectures, concepts })
    }

    /// 슬라이드 정리본 저장 (있으면 바꾼다)
    pub fn set_digest(&self, lecture: i64, slide_no: i64, body: &str) -> rusqlite::Result<()> {
        self.conn
            .execute(
                "INSERT INTO slide_digests (lecture_id, slide_no, body, created_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (lecture_id, slide_no) DO UPDATE SET body = excluded.body, created_at = excluded.created_at",
                params![lecture, slide_no, body.trim(), unix_now()],
            )
            .map(|_| ())
    }

    /// 회차의 정리본: 슬라이드 번호 → 본문
    pub fn digests(&self, lecture: i64) -> rusqlite::Result<std::collections::HashMap<i64, String>> {
        self.conn
            .prepare("SELECT slide_no, body FROM slide_digests WHERE lecture_id = ?1")?
            .query_map([lecture], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect()
    }

    /// 과목에 Canvas 과목을 연결 (None = 연결 해제, 가져온 항목도 지운다)
    pub fn set_canvas_course(&self, subject: i64, course: Option<i64>) -> rusqlite::Result<()> {
        if course.is_none() {
            self.conn.execute("DELETE FROM canvas_items WHERE subject_id = ?1", [subject])?;
        }
        self.conn.execute("UPDATE subjects SET canvas_course = ?2, canvas_synced = NULL WHERE id = ?1", params![subject, course]).map(|_| ())
    }

    /// 동기화 결과 저장: 그 종류의 항목을 통째로 바꾸되, 이미 받은 파일 경로는 남긴다
    pub fn replace_canvas_items(&mut self, subject: i64, kind: &str, items: &[CanvasItem]) -> rusqlite::Result<()> {
        let tx = self.conn.transaction()?;
        let kept: std::collections::HashMap<i64, String> = tx
            .prepare("SELECT canvas_id, local_path FROM canvas_items WHERE subject_id = ?1 AND kind = ?2 AND local_path IS NOT NULL")?
            .query_map(params![subject, kind], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        tx.execute("DELETE FROM canvas_items WHERE subject_id = ?1 AND kind = ?2", params![subject, kind])?;
        for i in items {
            tx.execute(
                "INSERT OR REPLACE INTO canvas_items (subject_id, kind, canvas_id, title, body, at, due_at, url, size, local_path)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![subject, kind, i.canvas_id, i.title, i.body, i.at, i.due_at, i.url, i.size, i.local_path.clone().or_else(|| kept.get(&i.canvas_id).cloned())],
            )?;
        }
        tx.execute("UPDATE subjects SET canvas_synced = datetime('now', 'localtime') WHERE id = ?1", [subject])?;
        tx.commit()
    }

    /// 과목의 Canvas 항목 (kind가 있으면 그 종류만). 공지·파일은 최근 먼저, 과제는 마감 가까운 순
    pub fn canvas_items(&self, subject: i64, kind: Option<&str>) -> rusqlite::Result<Vec<CanvasItem>> {
        self.conn
            .prepare(
                "SELECT kind, canvas_id, title, body, at, due_at, url, size, local_path FROM canvas_items
                 WHERE subject_id = ?1 AND (?2 IS NULL OR kind = ?2)
                 ORDER BY kind, CASE WHEN kind = 'assignment' THEN COALESCE(due_at, '9999') END, at DESC, canvas_id DESC",
            )?
            .query_map(params![subject, kind], |r| {
                Ok(CanvasItem {
                    kind: r.get(0)?,
                    canvas_id: r.get(1)?,
                    title: r.get(2)?,
                    body: r.get(3)?,
                    at: r.get(4)?,
                    due_at: r.get(5)?,
                    url: r.get(6)?,
                    size: r.get(7)?,
                    local_path: r.get(8)?,
                })
            })?
            .collect()
    }

    /// 대시보드: 전 과목 최근 Canvas 공지 (게시 순, 본문은 앞 200자만)
    pub fn recent_announcements(&self, limit: i64) -> rusqlite::Result<Vec<Announcement>> {
        self.conn
            .prepare(
                "SELECT c.subject_id, s.name, c.canvas_id, c.title, substr(c.body, 1, 200), c.at FROM canvas_items c JOIN subjects s ON s.id = c.subject_id
                 WHERE c.kind = 'announcement' ORDER BY c.at IS NULL, c.at DESC, c.canvas_id DESC LIMIT ?1",
            )?
            .query_map([limit], |r| Ok(Announcement { subject_id: r.get(0)?, subject: r.get(1)?, canvas_id: r.get(2)?, title: r.get(3)?, preview: r.get(4)?, at: r.get(5)? }))?
            .collect()
    }

    /// 캘린더·대시보드: 모든 과목의 시험(날짜)·Canvas 과제 마감·Canvas 일정. 시각 순
    pub fn calendar(&self) -> rusqlite::Result<Vec<CalEvent>> {
        let mut v: Vec<CalEvent> = self
            .conn
            .prepare(
                "SELECT e.subject_id, s.name, 'exam', e.name, e.date, e.id FROM exams e JOIN subjects s ON s.id = e.subject_id WHERE e.date IS NOT NULL
                 UNION ALL
                 SELECT c.subject_id, s.name, c.kind, c.title, CASE c.kind WHEN 'assignment' THEN c.due_at ELSE c.at END, c.canvas_id
                   FROM canvas_items c JOIN subjects s ON s.id = c.subject_id
                  WHERE (c.kind = 'assignment' AND c.due_at IS NOT NULL) OR (c.kind = 'event' AND c.at IS NOT NULL)",
            )?
            .query_map([], |r| Ok(CalEvent { subject_id: r.get(0)?, subject: r.get(1)?, kind: r.get(2)?, title: r.get(3)?, at: r.get(4)?, id: r.get(5)? }))?
            .collect::<rusqlite::Result<_>>()?;
        v.sort_by(|a, b| a.at.cmp(&b.at));
        Ok(v)
    }

    pub fn set_canvas_file_path(&self, subject: i64, canvas_id: i64, path: &str) -> rusqlite::Result<()> {
        self.conn
            .execute("UPDATE canvas_items SET local_path = ?3 WHERE subject_id = ?1 AND kind = 'file' AND canvas_id = ?2", params![subject, canvas_id, path])
            .map(|_| ())
    }

    /// 노트를 시험 대비 자료로 묶는다
    pub fn set_note_exam(&self, note: i64, exam: Option<i64>) -> rusqlite::Result<()> {
        self.conn.execute("UPDATE notes SET exam_id = ?2 WHERE id = ?1", params![note, exam]).map(|_| ())
    }

    /// 시험 추가. 범위는 회차 id 목록
    pub fn add_exam(&self, subject: i64, name: &str, date: Option<&str>, lectures: &[i64]) -> rusqlite::Result<i64> {
        self.conn.execute(
            "INSERT INTO exams (subject_id, name, date, lectures, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![subject, name.trim(), date, serde_json::to_string(lectures).unwrap_or_default(), unix_now()],
        )?;
        let id = self.conn.last_insert_rowid();
        self.pull_before_exam(id, unix_now())?;
        Ok(id)
    }

    pub fn update_exam(&self, id: i64, name: &str, date: Option<&str>, lectures: &[i64]) -> rusqlite::Result<()> {
        self.conn
            .execute(
                "UPDATE exams SET name = ?2, date = ?3, lectures = ?4 WHERE id = ?1",
                params![id, name.trim(), date, serde_json::to_string(lectures).unwrap_or_default()],
            )?;
        self.pull_before_exam(id, unix_now()).map(|_| ())
    }

    pub fn delete_exam(&self, id: i64) -> rusqlite::Result<()> {
        self.conn.execute("UPDATE notes SET exam_id = NULL WHERE exam_id = ?1", [id])?;
        self.conn.execute("DELETE FROM exams WHERE id = ?1", [id]).map(|_| ())
    }

    /// 과목의 시험 (날짜 가까운 순, 날짜 없는 것은 뒤) + 범위 안 카드·문항 수, 학습 자료 수
    pub fn exams(&self, subject: Option<i64>, id: Option<i64>) -> rusqlite::Result<Vec<Exam>> {
        self.conn
            .prepare(
                "SELECT e.id, e.subject_id, e.name, e.date, e.lectures,
                   (SELECT COUNT(*) FROM cards c WHERE c.lecture_id IN (SELECT value FROM json_each(e.lectures))),
                   (SELECT COUNT(*) FROM questions q WHERE q.lecture_id IN (SELECT value FROM json_each(e.lectures))),
                   (SELECT COUNT(*) FROM notes n WHERE n.exam_id = e.id)
                 FROM exams e WHERE (?1 IS NULL OR e.subject_id = ?1) AND (?2 IS NULL OR e.id = ?2)
                 ORDER BY e.date IS NULL, e.date, e.id",
            )?
            .query_map(params![subject, id], |r| {
                let lectures: String = r.get(4)?;
                Ok(Exam {
                    id: r.get(0)?,
                    subject_id: r.get(1)?,
                    name: r.get(2)?,
                    date: r.get(3)?,
                    lectures: serde_json::from_str(&lectures).unwrap_or_default(),
                    cards: r.get(5)?,
                    questions: r.get(6)?,
                    guides: r.get(7)?,
                })
            })?
            .collect()
    }

    /// 시험 범위의 카드 전부 (몰아 복습용, 복습 시각과 상관없이 복습 시각 순)
    pub fn exam_cards(&self, exam: i64) -> rusqlite::Result<Vec<Card>> {
        self.conn
            .prepare(&format!(
                "{CARD_COLS} WHERE c.lecture_id IN (SELECT value FROM json_each((SELECT lectures FROM exams WHERE id = ?1))) ORDER BY c.due, c.id"
            ))?
            .query_map([exam], card_row)?
            .collect()
    }

    /// 회차가 범위에 든 가장 가까운 시험의 전날 0시(현지). 이미 전날이거나 지난 시험은 빼고
    pub fn exam_cap(&self, lecture: Option<i64>, now: i64) -> rusqlite::Result<Option<i64>> {
        let Some(l) = lecture else { return Ok(None) };
        self.conn.query_row(
            &format!("SELECT MIN({EXAM_EVE}) FROM exams e WHERE e.date LIKE '____-__-__' AND ?1 IN (SELECT value FROM json_each(e.lectures)) AND {EXAM_EVE} > ?2"),
            params![l, now],
            |r| r.get(0),
        )
    }

    /// 시험을 만들거나 고치면: 범위 카드 중 다음 복습이 시험 뒤로 잡힌 것을 전날 0시로 당긴다 (새 카드는 이미 오늘이라 그대로)
    fn pull_before_exam(&self, exam: i64, now: i64) -> rusqlite::Result<usize> {
        self.conn.execute(
            &format!(
                "UPDATE cards SET due = (SELECT {EXAM_EVE} FROM exams e WHERE e.id = ?1)
                 WHERE reps > 0 AND lecture_id IN (SELECT value FROM json_each((SELECT lectures FROM exams WHERE id = ?1)))
                   AND due > (SELECT {EXAM_EVE} FROM exams e WHERE e.id = ?1 AND e.date LIKE '____-__-__' AND {EXAM_EVE} > ?2)"
            ),
            params![exam, now],
        )
    }

    /// 날짜가 남은 모든 시험에 pull_before_exam (daemon 시작 때)
    pub fn pull_before_exams(&self, now: i64) -> rusqlite::Result<usize> {
        let ids: Vec<i64> = self.conn.prepare("SELECT id FROM exams WHERE date IS NOT NULL")?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        ids.into_iter().map(|id| self.pull_before_exam(id, now)).sum()
    }

    /// 시험 범위의 문항 전부 (회차·퀴즈 순서)
    pub fn exam_questions(&self, exam: i64) -> rusqlite::Result<Vec<Question>> {
        self.conn
            .prepare(&format!(
                "{QUESTION_COLS} WHERE q.lecture_id IN (SELECT value FROM json_each((SELECT lectures FROM exams WHERE id = ?1))) ORDER BY q.lecture_id, q.quiz_id, q.idx"
            ))?
            .query_map([exam], question_row)?
            .collect()
    }

    pub fn add_note(&self, subject: i64, lecture: Option<i64>, kind: &str, title: &str, body: &str, author: &str) -> rusqlite::Result<i64> {
        self.conn.execute(
            "INSERT INTO notes (subject_id, lecture_id, kind, title, body, author, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![subject, lecture, kind, title.trim(), body.trim(), author, unix_now()],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// 과목의 노트 (최근 먼저)
    pub fn notes(&self, subject: i64) -> rusqlite::Result<Vec<Note>> {
        self.conn.prepare(&format!("{NOTE_COLS} WHERE n.subject_id = ?1 ORDER BY n.id DESC"))?.query_map([subject], note_row)?.collect()
    }

    pub fn note(&self, id: i64) -> rusqlite::Result<Option<Note>> {
        self.conn.query_row(&format!("{NOTE_COLS} WHERE n.id = ?1"), [id], note_row).optional()
    }

    pub fn add_material(&self, subject: i64, title: &str, path: &str, size: i64) -> rusqlite::Result<i64> {
        self.conn.execute("INSERT INTO materials (subject_id, title, path, size) VALUES (?1, ?2, ?3, ?4)", params![subject, title, path, size])?;
        Ok(self.conn.last_insert_rowid())
    }

    /// 과목 자료 (최근 먼저)
    pub fn materials(&self, subject: i64) -> rusqlite::Result<Vec<Material>> {
        self.conn
            .prepare("SELECT id, subject_id, title, path, size, added_at FROM materials WHERE subject_id = ?1 ORDER BY id DESC")?
            .query_map([subject], material_row)?
            .collect()
    }

    pub fn material(&self, id: i64) -> rusqlite::Result<Option<Material>> {
        self.conn.query_row("SELECT id, subject_id, title, path, size, added_at FROM materials WHERE id = ?1", [id], material_row).optional()
    }

    pub fn delete_material(&self, id: i64) -> rusqlite::Result<()> {
        self.conn.execute("DELETE FROM materials WHERE id = ?1", [id]).map(|_| ())
    }

    pub fn delete_note(&self, id: i64) -> rusqlite::Result<()> {
        self.conn.execute("DELETE FROM notes WHERE id = ?1", [id]).map(|_| ())
    }

    pub fn delete_quiz(&self, id: i64) -> rusqlite::Result<()> {
        self.conn.execute("DELETE FROM quizzes WHERE id = ?1", [id]).map(|_| ())
    }

    /// 회차의 발화 전부 (슬라이드 없는 음성 회차의 리더용)
    pub fn segments(&self, lecture: i64) -> rusqlite::Result<Vec<Utt>> {
        self.conn
            .prepare("SELECT start_ms, end_ms, raw_text, words_json FROM segments WHERE lecture_id = ?1 ORDER BY idx")?
            .query_map([lecture], |r| Ok(Utt { start_ms: r.get(0)?, end_ms: r.get(1)?, raw: r.get(2)?, words_json: r.get(3)? }))?
            .collect()
    }

    /// (미디어 경로, 제목, 종류)
    pub fn lecture_media(&self, id: i64) -> rusqlite::Result<Option<(String, String, String)>> {
        self.conn.query_row("SELECT media_path, title, kind FROM lectures WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()
    }

    pub fn subject_name(&self, id: i64) -> rusqlite::Result<Option<String>> {
        self.conn.query_row("SELECT name FROM subjects WHERE id = ?1", [id], |r| r.get(0)).optional()
    }

    /// 이름이 이미 있으면 UNIQUE 위반 에러
    pub fn rename_subject(&self, id: i64, name: &str) -> rusqlite::Result<()> {
        self.conn.execute("UPDATE subjects SET name = ?1 WHERE id = ?2", params![name, id])?;
        self.conn.execute("UPDATE lectures SET subject = ?1 WHERE subject_id = ?2", params![name, id]).map(|_| ())
    }

    /// 과목만 지운다. 회차(강의)와 결과는 남고 "과목 없음"으로 간다.
    pub fn delete_subject(&self, id: i64) -> rusqlite::Result<()> {
        self.conn.execute("UPDATE lectures SET subject_id = NULL, subject = NULL, no = NULL WHERE subject_id = ?1", [id])?;
        self.conn.execute("DELETE FROM subjects WHERE id = ?1", [id]).map(|_| ())
    }

    /// 같은 파일(해시)이면 기존 강의 id를 돌려준다 → 캐시를 그대로 다시 쓴다.
    pub fn upsert_lecture(&self, title: &str, media: &str, hash: &str, kind: &str) -> rusqlite::Result<i64> {
        if let Some(id) = self
            .conn
            .query_row("SELECT id FROM lectures WHERE media_hash = ?1", [hash], |r| r.get(0))
            .optional()?
        {
            self.conn.execute("UPDATE lectures SET media_path = ?1 WHERE id = ?2", params![media, id])?;
            return Ok(id);
        }
        self.conn.execute(
            "INSERT INTO lectures (title, media_path, media_hash, kind, status) VALUES (?1, ?2, ?3, ?4, 'new')",
            params![title, media, hash, kind],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// 이전 처리 결과(발화)가 남아 있나. 다시 처리하다 취소하면 이전 결과로 돌아간다
    pub fn lecture_has_result(&self, id: i64) -> rusqlite::Result<bool> {
        self.conn.query_row("SELECT EXISTS(SELECT 1 FROM segments WHERE lecture_id = ?1)", [id], |r| r.get(0))
    }

    pub fn set_lecture_status(&self, id: i64, status: &str) -> rusqlite::Result<()> {
        self.conn.execute("UPDATE lectures SET status = ?1 WHERE id = ?2", params![status, id]).map(|_| ())
    }

    /// `spec`: 요청 JSON. "다시 시도"가 같은 요청을 다시 큐에 넣을 때 쓴다.
    pub fn add_job(&self, lecture_id: i64, spec: &str) -> rusqlite::Result<i64> {
        self.conn.execute("INSERT INTO jobs (lecture_id, status, spec) VALUES (?1, 'queued', ?2)", params![lecture_id, spec])?;
        let id = self.conn.last_insert_rowid();
        // 대기열 순서: 처음엔 들어온 순서(id). 순서를 바꾸면 이웃과 prio를 맞바꾼다
        self.conn.execute("UPDATE jobs SET prio = id WHERE id = ?1", [id])?;
        Ok(id)
    }

    /// 대기열 맨 앞 작업 (작업 id, 회차 id, 요청 JSON)
    pub fn next_queued(&self) -> rusqlite::Result<Option<(i64, i64, String)>> {
        self.conn
            .query_row(
                "SELECT id, lecture_id, spec FROM jobs WHERE status = 'queued' AND spec IS NOT NULL ORDER BY COALESCE(prio, id), id LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
    }

    /// 대기 중인 작업을 실행 중으로 차지한다. 그사이 취소됐으면 false (취소와 꺼내기가 겹쳐도 한쪽만 이긴다)
    pub fn claim_job(&self, id: i64) -> rusqlite::Result<bool> {
        Ok(self.conn.execute("UPDATE jobs SET status = 'running', updated_at = datetime('now') WHERE id = ?1 AND status = 'queued'", [id])? == 1)
    }

    /// 실행 중 + 대기 중 작업, 처리될 순서대로
    pub fn queue(&self) -> rusqlite::Result<Vec<QueueRow>> {
        self.conn
            .prepare(
                "SELECT j.id, j.lecture_id, l.title, j.status FROM jobs j JOIN lectures l ON l.id = j.lecture_id
                 WHERE j.status IN ('running', 'queued') ORDER BY j.status = 'running' DESC, COALESCE(j.prio, j.id), j.id",
            )?
            .query_map([], |r| Ok(QueueRow { id: r.get(0)?, lecture_id: r.get(1)?, title: r.get(2)?, status: r.get(3)? }))?
            .collect()
    }

    /// 대기 중 작업 순서 바꾸기: -1 = 한 칸 앞, 1 = 한 칸 뒤, 0 = 맨 앞. 움직였으면 true
    pub fn move_job(&mut self, id: i64, dir: i32) -> rusqlite::Result<bool> {
        let tx = self.conn.transaction()?;
        let q: Vec<(i64, i64)> = tx
            .prepare("SELECT id, COALESCE(prio, id) FROM jobs WHERE status = 'queued' ORDER BY COALESCE(prio, id), id")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let Some(i) = q.iter().position(|(j, _)| *j == id) else { return Ok(false) };
        let mut ids: Vec<i64> = q.iter().map(|(j, _)| *j).collect();
        let to = if dir == 0 { 0 } else { i as i64 + dir.signum() as i64 };
        let moved = to >= 0 && (to as usize) < ids.len() && to as usize != i;
        if moved {
            let j = ids.remove(i);
            ids.insert(to as usize, j);
            // 대기열을 새 순서대로 다시 매긴다 (첫 prio부터 1씩)
            let base = q[0].1;
            for (k, j) in ids.iter().enumerate() {
                tx.execute("UPDATE jobs SET prio = ?2 WHERE id = ?1", params![j, base + k as i64])?;
            }
        }
        tx.commit()?;
        Ok(moved)
    }

    /// daemon을 켤 때: 지난번에 실행 중이던 작업은 중단으로 적고, 그 회차는 이전 결과가 있으면 ready로 돌린다. 대기 중 작업은 그대로 이어서 처리
    pub fn interrupt_running(&self) -> rusqlite::Result<usize> {
        let n = self.conn.execute(
            "UPDATE jobs SET status = 'error', error = 'daemon이 처리 도중 종료되어 중단되었습니다.', updated_at = datetime('now') WHERE status = 'running'",
            [],
        )?;
        self.conn.execute(
            "UPDATE lectures SET status = CASE WHEN EXISTS(SELECT 1 FROM segments s WHERE s.lecture_id = lectures.id) THEN 'ready' ELSE 'error' END
             WHERE status = 'processing'",
            [],
        )?;
        Ok(n)
    }

    /// 끝난 작업 (완료·실패·취소), 최근 먼저. 오른쪽 패널의 "끝남" 목록
    pub fn recent_jobs(&self, limit: i64) -> rusqlite::Result<Vec<JobRow>> {
        self.conn
            .prepare(
                "SELECT j.id, j.lecture_id, l.title, j.status, j.error, j.updated_at FROM jobs j JOIN lectures l ON l.id = j.lecture_id
                 WHERE j.status IN ('done', 'error', 'cancelled') ORDER BY j.updated_at DESC, j.id DESC LIMIT ?1",
            )?
            .query_map([limit], |r| Ok(JobRow { id: r.get(0)?, lecture_id: r.get(1)?, title: r.get(2)?, status: r.get(3)?, error: r.get(4)?, updated_at: r.get(5)? }))?
            .collect()
    }

    /// (상태, 에러). daemon 재시작으로 메모리 상태가 없을 때 쓴다.
    pub fn job_row(&self, job: i64) -> rusqlite::Result<Option<(String, Option<String>)>> {
        self.conn.query_row("SELECT status, error FROM jobs WHERE id = ?1", [job], |r| Ok((r.get(0)?, r.get(1)?))).optional()
    }

    /// (강의 id, 요청 JSON)
    pub fn job_spec(&self, job: i64) -> rusqlite::Result<Option<(i64, String)>> {
        self.conn
            .query_row("SELECT lecture_id, spec FROM jobs WHERE id = ?1 AND spec IS NOT NULL", [job], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
    }

    pub fn set_job(&self, id: i64, status: &str, error: Option<&str>) -> rusqlite::Result<()> {
        self.conn
            .execute(
                "UPDATE jobs SET status = ?1, error = ?2, updated_at = datetime('now') WHERE id = ?3",
                params![status, error, id],
            )
            .map(|_| ())
    }

    /// 한 강의의 발화/슬라이드를 통째로 바꾼다 (트랜잭션 1번).
    pub fn replace_results(&mut self, lecture_id: i64, segs: &[SegmentRow], slides: &[SlideRow]) -> rusqlite::Result<()> {
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM segments WHERE lecture_id = ?1", [lecture_id])?;
        tx.execute("DELETE FROM slides WHERE lecture_id = ?1", [lecture_id])?;
        {
            let mut st = tx.prepare(
                "INSERT INTO segments (lecture_id, idx, start_ms, end_ms, raw_text, words_json, slide_idx) VALUES (?1,?2,?3,?4,?5,?6,?7)",
            )?;
            for (i, s) in segs.iter().enumerate() {
                st.execute(params![lecture_id, i as i64, s.start_ms, s.end_ms, s.raw_text, s.words_json, s.slide_idx])?;
            }
            let mut st = tx.prepare(
                "INSERT INTO slides (lecture_id, idx, start_s, end_s, image, pdf, page, score, text) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            )?;
            for (i, s) in slides.iter().enumerate() {
                st.execute(params![lecture_id, i as i64, s.start_s, s.end_s, s.image, s.pdf, s.page, s.score, s.text])?;
            }
        }
        tx.commit()
    }

    pub fn set_duration(&self, id: i64, secs: f64) -> rusqlite::Result<()> {
        self.conn.execute("UPDATE lectures SET duration_s = ?1 WHERE id = ?2", params![secs, id]).map(|_| ())
    }

    /// 과목을 옮기면 그 과목의 마지막 회차 다음 번호를 받는다. 같은 과목이면 번호 그대로.
    pub fn set_subject(&self, id: i64, subject: Option<&str>) -> rusqlite::Result<()> {
        let sid = subject.map(|n| self.ensure_subject(n)).transpose()?;
        self.conn
            .execute(
                "UPDATE lectures SET subject = ?1, subject_id = ?2,
                   no = CASE WHEN ?2 IS NULL THEN NULL
                        ELSE (SELECT COALESCE(MAX(no), 0) + 1 FROM lectures WHERE subject_id = ?2 AND id != ?3) END
                 WHERE id = ?3 AND subject_id IS NOT ?2",
                params![subject, sid, id],
            )
            .map(|_| ())
    }

    pub fn list_lectures(&self) -> rusqlite::Result<Vec<LectureInfo>> {
        let mut st = self.conn.prepare(
            "SELECT l.id, l.title, l.kind, l.status, s.name,
                    (SELECT COUNT(*) FROM slides s WHERE s.lecture_id = l.id),
                    (SELECT COUNT(DISTINCT c.slide_idx) FROM corrections c WHERE c.lecture_id = l.id),
                    l.duration_s, l.created_at,
                    (SELECT MAX(j.id) FROM jobs j WHERE j.lecture_id = l.id), l.subject_id, l.no
             FROM lectures l LEFT JOIN subjects s ON s.id = l.subject_id ORDER BY l.id DESC",
        )?;
        st.query_map([], |r| {
            Ok(LectureInfo {
                id: r.get(0)?,
                title: r.get(1)?,
                kind: r.get(2)?,
                status: r.get(3)?,
                subject: r.get(4)?,
                slides: r.get(5)?,
                corrected: r.get(6)?,
                duration_s: r.get(7)?,
                created_at: r.get(8)?,
                last_job: r.get(9)?,
                subject_id: r.get(10)?,
                no: r.get(11)?,
            })
        })?
        .collect()
    }

    /// 슬라이드 번호 `from..=to` (1부터). 발화는 slide_idx로 묶는다.
    pub fn slides(&self, lecture: i64, from: i64, to: i64) -> rusqlite::Result<Vec<SlideView>> {
        let mut st = self.conn.prepare(
            "SELECT idx, start_s, end_s, image, pdf, page, text FROM slides
             WHERE lecture_id = ?1 AND idx BETWEEN ?2 AND ?3 ORDER BY idx",
        )?;
        let mut out: Vec<SlideView> = st
            .query_map(params![lecture, from - 1, to - 1], |r| {
                let pdf: Option<String> = r.get(4)?;
                let page: Option<i64> = r.get(5)?;
                Ok(SlideView {
                    no: r.get::<_, i64>(0)? + 1,
                    start_s: r.get(1)?,
                    end_s: r.get(2)?,
                    image: r.get(3)?,
                    page: pdf.zip(page),
                    text: r.get(6)?,
                    utterances: vec![],
                    corrected: None,
                })
            })?
            .collect::<Result<_, _>>()?;
        let mut us = self.conn.prepare(
            "SELECT start_ms, end_ms, raw_text, words_json FROM segments WHERE lecture_id = ?1 AND slide_idx = ?2 ORDER BY idx",
        )?;
        let mut cs = self.conn.prepare(
            "SELECT text, title, version, summary, notes FROM corrections WHERE lecture_id = ?1 AND slide_idx = ?2
             ORDER BY version DESC LIMIT 1",
        )?;
        for v in &mut out {
            v.utterances = us
                .query_map(params![lecture, v.no - 1], |r| Ok(Utt { start_ms: r.get(0)?, end_ms: r.get(1)?, raw: r.get(2)?, words_json: r.get(3)? }))?
                .collect::<Result<_, _>>()?;
            v.corrected = cs
                .query_row(params![lecture, v.no - 1], |r| {
                    Ok(Corrected { text: r.get(0)?, title: r.get(1)?, version: r.get(2)?, summary: r.get(3)?, notes: r.get(4)? })
                })
                .optional()?;
        }
        Ok(out)
    }

    /// 새 버전으로 교정본 저장. 돌려주는 값 = 버전 번호.
    #[allow(clippy::too_many_arguments)]
    pub fn add_correction(
        &self,
        lecture: i64,
        no: i64,
        author: &str,
        text: &str,
        edits_json: &str,
        summary: Option<&str>,
        title: Option<&str>,
        notes: Option<&str>,
    ) -> rusqlite::Result<i64> {
        let v: i64 = self.conn.query_row(
            "SELECT COALESCE(MAX(version), 0) + 1 FROM corrections WHERE lecture_id = ?1 AND slide_idx = ?2",
            params![lecture, no - 1],
            |r| r.get(0),
        )?;
        self.conn.execute(
            "INSERT INTO corrections (lecture_id, slide_idx, version, author, text, edits_json, summary, title, notes)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![lecture, no - 1, v, author, text, edits_json, summary, title, notes],
        )?;
        Ok(v)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_separates_parts() {
        assert_ne!(key(&["ab", "c"]), key(&["a", "bc"]));
        assert_eq!(key(&["x", "1"]), key(&["x", "1"]));
    }

    #[test]
    fn cache_roundtrip_and_miss() {
        let dir = std::env::temp_dir().join(format!("lecnote-cache-test-{}", std::process::id()));
        let c = Cache { dir: dir.clone() };
        assert_eq!(c.get::<Vec<u32>>("stt", "k1"), None);
        c.put("stt", "k1", &vec![1u32, 2]).unwrap();
        assert_eq!(c.get::<Vec<u32>>("stt", "k1"), Some(vec![1, 2]));
        assert_eq!(c.get::<Vec<u32>>("stt", "k2"), None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn concurrent_open_waits_instead_of_locked() {
        let p = std::env::temp_dir().join(format!("lecnote-db-test-{}.db", std::process::id()));
        let hs: Vec<_> = (0..8).map(|_| {
            let p = p.clone();
            std::thread::spawn(move || Store::open(&p).map(|_| ()))
        }).collect();
        for h in hs {
            h.join().unwrap().expect("동시에 열어도 성공해야 함");
        }
        for ext in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{ext}", p.display()));
        }
    }

    #[test]
    fn slides_group_utterances_and_latest_correction() {
        let mut s = Store::open(Path::new(":memory:")).unwrap();
        let id = s.upsert_lecture("t", "a.mp4", "h", "video").unwrap();
        let job = s.add_job(id, r#"{"media":"a.mp4"}"#).unwrap();
        assert_eq!(s.job_spec(job).unwrap(), Some((id, r#"{"media":"a.mp4"}"#.to_string())));
        let seg =|t: &str, sl| SegmentRow { start_ms: 0, end_ms: 1, raw_text: t.into(), words_json: "[]".into(), slide_idx: Some(sl) };
        let sl = || SlideRow { start_s: 0.0, end_s: 1.0, image: None, pdf: Some("a.pdf".into()), page: Some(3), score: Some(0.9), text: Some("Type bool".into()) };
        s.replace_results(id, &[seg("가", 0), seg("나", 1), seg("다", 1)], &[sl(), sl()]).unwrap();
        s.add_correction(id, 2, "claude", "나 다 v1", "[]", None, None, None).unwrap();
        assert_eq!(s.add_correction(id, 2, "claude", "나 다 v2", "[]", None, Some("제목"), None).unwrap(), 2);
        let v = s.slides(id, 2, 2).unwrap();
        assert_eq!(v.len(), 1);
        assert_eq!(v[0].utterances.iter().map(|u| u.raw.as_str()).collect::<Vec<_>>(), ["나", "다"]);
        let c = v[0].corrected.as_ref().unwrap();
        assert_eq!((c.text.as_str(), c.title.as_deref(), c.version), ("나 다 v2", Some("제목"), 2));
        assert_eq!(v[0].page, Some(("a.pdf".into(), 3)));
        let l = &s.list_lectures().unwrap()[0];
        assert_eq!((l.slides, l.corrected), (2, 1));
    }

    #[test]
    fn old_db_gets_new_columns() {
        let p = std::env::temp_dir().join(format!("lecnote-migrate-{}.db", std::process::id()));
        {
            let c = Connection::open(&p).unwrap();
            c.execute_batch(
                "CREATE TABLE lectures (id INTEGER PRIMARY KEY, title TEXT NOT NULL, media_path TEXT NOT NULL,
                 media_hash TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, status TEXT NOT NULL,
                 created_at TEXT NOT NULL DEFAULT (datetime('now')));",
            )
            .unwrap();
        }
        let s = Store::open(&p).unwrap();
        let id = s.upsert_lecture("t", "a", "h", "video").unwrap();
        s.set_duration(id, 60.0).unwrap();
        assert_eq!(s.list_lectures().unwrap()[0].duration_s, Some(60.0));
        drop(s);
        for ext in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{ext}", p.display()));
        }
    }

    #[test]
    fn subjects_number_sessions_and_survive_rename_delete() {
        let s = Store::open(Path::new(":memory:")).unwrap();
        let a = s.upsert_lecture("1", "a", "h1", "video").unwrap();
        let b = s.upsert_lecture("2", "b", "h2", "video").unwrap();
        s.set_subject(a, Some("C++")).unwrap();
        s.set_subject(b, Some("C++")).unwrap();
        s.set_subject(b, Some("C++")).unwrap(); // 같은 과목 다시 → 번호 그대로
        let no = |id| s.list_lectures().unwrap().into_iter().find(|l| l.id == id).unwrap().no;
        assert_eq!((no(a), no(b)), (Some(1), Some(2)));
        let id = s.ensure_subject("C++").unwrap();
        assert_eq!(s.list_subjects().unwrap()[0].lectures, 2);
        s.rename_subject(id, "C++ 프로그래밍").unwrap();
        assert_eq!(s.list_lectures().unwrap()[0].subject.as_deref(), Some("C++ 프로그래밍"));
        assert!(s.rename_subject(s.ensure_subject("선형대수").unwrap(), "C++ 프로그래밍").is_err());
        s.delete_subject(id).unwrap();
        let l = s.list_lectures().unwrap();
        assert_eq!(l.len(), 2);
        assert!(l.iter().all(|l| l.subject_id.is_none() && l.no.is_none()));
    }

    #[test]
    fn legacy_subject_text_migrates_to_table() {
        let p = std::env::temp_dir().join(format!("lecnote-subj-migrate-{}.db", std::process::id()));
        {
            let c = Connection::open(&p).unwrap();
            c.execute_batch(
                "CREATE TABLE lectures (id INTEGER PRIMARY KEY, title TEXT NOT NULL, media_path TEXT NOT NULL,
                 media_hash TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, status TEXT NOT NULL, subject TEXT,
                 created_at TEXT NOT NULL DEFAULT (datetime('now')));
                 INSERT INTO lectures (title, media_path, media_hash, kind, status, subject) VALUES
                   ('a','a','1','video','ready','C++'), ('b','b','2','video','ready',NULL), ('c','c','3','video','ready','C++');",
            )
            .unwrap();
        }
        let s = Store::open(&p).unwrap();
        let subj = s.list_subjects().unwrap();
        assert_eq!((subj.len(), subj[0].name.as_str(), subj[0].lectures), (1, "C++", 2));
        let mut nos: Vec<_> = s.list_lectures().unwrap().into_iter().map(|l| (l.title, l.no)).collect();
        nos.sort();
        assert_eq!(nos, [("a".into(), Some(1)), ("b".into(), None), ("c".into(), Some(2))]);
        drop(s);
        for ext in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{ext}", p.display()));
        }
    }

    #[test]
    fn chats_store_messages_and_cascade() {
        let s = Store::open(Path::new(":memory:")).unwrap();
        let subj = s.ensure_subject("C++").unwrap();
        let lec = s.upsert_lecture("5주차", "a", "h", "video").unwrap();
        let c = s.add_chat(subj, Some(lec), "", "sid-1").unwrap();
        assert!(!s.chats(Some(subj), None).unwrap()[0].started);
        s.add_message(c, "user", "요약해줘", None).unwrap();
        assert!(!s.chats(None, Some(c)).unwrap()[0].started, "사용자 메시지만으론 세션 시작 아님");
        s.add_message(c, "tool", "", Some(&serde_json::json!({"name": "get_outline", "ok": true}))).unwrap();
        s.add_message(c, "assistant", "7장입니다", None).unwrap();
        s.add_chat_tokens(c, 10, 5).unwrap();
        let info = &s.chats(Some(subj), None).unwrap()[0];
        assert!(info.started);
        assert_eq!((info.tokens_in, info.tokens_out, info.lecture_title.as_deref()), (10, 5, Some("5주차")));
        let m = s.messages(c).unwrap();
        assert_eq!(m.iter().map(|m| m.role.as_str()).collect::<Vec<_>>(), ["user", "tool", "assistant"]);
        assert_eq!(m[1].meta.as_ref().unwrap()["name"], "get_outline");
        s.conn.execute("DELETE FROM subjects WHERE id = ?1", [subj]).unwrap();
        assert!(s.chats(None, None).unwrap().is_empty(), "과목을 지우면 대화도 지워진다");
    }

    #[test]
    fn cards_dedupe_review_and_cascade() {
        let s = Store::open(Path::new(":memory:")).unwrap();
        let subj = s.ensure_subject("C++").unwrap();
        let card = |front: &str| NewCard { kind: "qa".into(), front: front.into(), back: "답".into(), lecture_id: None, slide_no: None, concept: None };
        let ids = s.add_cards(subj, "claude", &[card("포인터란?"), card(" 포인터란? "), card("참조란?")]).unwrap();
        assert_eq!(ids.len(), 2, "앞면이 같으면 건너뛴다");
        let sub = &s.list_subjects().unwrap()[0];
        assert_eq!((sub.cards, sub.due), (2, 2), "새 카드는 바로 복습 대상");
        let now = unix_now();
        let due = s.review_card(ids[0], 3, now).unwrap().unwrap();
        assert_eq!(due - now, 3 * 86_400);
        assert_eq!(s.cards(subj, true).unwrap().len(), 1);
        let again = s.review_card(ids[1], 1, now).unwrap().unwrap();
        assert_eq!(again - now, fsrs::RELEARN_SECS);
        let c = s.card(ids[1]).unwrap().unwrap();
        assert_eq!((c.reps, c.lapses), (1, 0), "처음 보는 카드의 다시는 틀린 수가 아님");
        s.review_card(ids[0], 1, now + 3 * 86_400).unwrap();
        assert_eq!(s.card(ids[0]).unwrap().unwrap().lapses, 1, "복습 단계에서 잊으면 틀린 수");
        assert!(c.preview(now + 600, None)[0] == fsrs::RELEARN_SECS);
        assert!(s.edit_card(ids[1], "포인터란?", "").is_err(), "고칠 때도 중복 금지");
        s.conn.execute("DELETE FROM subjects WHERE id = ?1", [subj]).unwrap();
        assert_eq!(s.conn.query_row("SELECT COUNT(*) FROM reviews", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
    }

    #[test]
    fn undo_restores_card_before_last_review() {
        let s = Store::open(Path::new(":memory:")).unwrap();
        let subj = s.ensure_subject("C++").unwrap();
        let id = s.add_cards(subj, "user", &[NewCard { kind: "qa".into(), front: "q".into(), back: "a".into(), lecture_id: None, slide_no: None, concept: None }]).unwrap()[0];
        assert!(!s.undo_review(id).unwrap(), "평가가 없으면 되돌릴 것 없음");
        let now = unix_now();
        s.review_card(id, 3, now).unwrap();
        let after_first = s.card(id).unwrap().unwrap();
        s.review_card(id, 1, now + 4 * 86_400).unwrap();
        assert_eq!(s.card(id).unwrap().unwrap().lapses, 1);
        assert!(s.undo_review(id).unwrap());
        let c = s.card(id).unwrap().unwrap();
        assert_eq!((c.due, c.stability, c.difficulty, c.last_review, c.reps, c.lapses), (after_first.due, after_first.stability, after_first.difficulty, after_first.last_review, 1, 0));
        assert!(s.undo_review(id).unwrap());
        let c = s.card(id).unwrap().unwrap();
        assert_eq!((c.reps, c.stability, c.last_review), (0, None, None), "새 카드로 돌아감");
        assert_eq!(s.conn.query_row("SELECT COUNT(*) FROM reviews", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
    }

    #[test]
    fn quiz_attempts_and_wrong_questions() {
        let mut s = Store::open(Path::new(":memory:")).unwrap();
        let subj = s.ensure_subject("C++").unwrap();
        let lec = s.upsert_lecture("5주차", "a", "h", "video").unwrap();
        let q = |kind: &str, answer: &str| NewQuestion {
            kind: kind.into(),
            level: Some("적용".into()),
            stem: "출력은?".into(),
            choices: if kind == "mcq" { vec!["1".into(), "2".into(), "3".into(), "4".into()] } else { vec![] },
            answer: answer.into(),
            explanation: "해설".into(),
            lecture_id: None,
            slide_no: Some(3),
            concept: Some(" 반복  조건 ".into()),
        };
        let z = s.add_quiz(subj, Some(lec), "5주차 퀴즈", "claude", &[q("mcq", "2"), q("short", "i는 3")]).unwrap();
        let qs = s.questions(z).unwrap();
        assert_eq!(qs.len(), 2);
        assert_eq!(qs[0].choices.len(), 4);
        assert!(qs[1].choices.is_empty());
        assert_eq!(qs[0].lecture_id, Some(lec), "문항 회차는 퀴즈 회차를 따름");
        let t = 1_000_000;
        assert!(s.add_attempt(qs[0].id, false, "1", false, t).unwrap());
        assert!(s.add_attempt(qs[1].id, true, "3", false, t).unwrap());
        assert!(!s.add_attempt(9999, true, "", false, t).unwrap());
        let info = &s.quizzes(subj).unwrap()[0];
        assert_eq!((info.questions, info.attempted, info.correct), (2, 2, 1));
        assert_eq!(s.wrong_questions(subj, None).unwrap().iter().map(|q| q.id).collect::<Vec<_>>(), [qs[0].id]);
        s.add_attempt(qs[0].id, true, "2", false, t + 60).unwrap();
        assert_eq!(s.wrong_questions(subj, None).unwrap().len(), 1, "해설 본 직후 맞힌 건 아직 틀린 문항");
        assert_eq!(s.questions(z).unwrap()[0].last_correct, Some(true));
        s.add_attempt(qs[0].id, true, "2", false, t + WRONG_CLEAR_SECS).unwrap();
        assert!(s.wrong_questions(subj, None).unwrap().is_empty(), "12시간 뒤 다시 맞히면 빠짐");
        // 채점 바꾸기: 마지막 기록만 교체
        s.add_attempt(qs[1].id, false, "3", true, t + 10).unwrap();
        assert_eq!(s.conn.query_row("SELECT COUNT(*) FROM attempts WHERE question_id = ?1", [qs[1].id], |r| r.get::<_, i64>(0)).unwrap(), 1);
        assert_eq!(s.questions(z).unwrap()[1].last_correct, Some(false));
        s.conn.execute("DELETE FROM subjects WHERE id = ?1", [subj]).unwrap();
        assert_eq!(s.conn.query_row("SELECT COUNT(*) FROM attempts", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
    }

    #[test]
    fn progress_ranks_weak_concepts() {
        let mut s = Store::open(Path::new(":memory:")).unwrap();
        let subj = s.ensure_subject("C++").unwrap();
        let lec = s.upsert_lecture("5주차", "a", "h", "video").unwrap();
        s.set_subject(lec, Some("C++")).unwrap();
        let card = |front: &str, concept: &str| NewCard {
            kind: "qa".into(),
            front: front.into(),
            back: "a".into(),
            lecture_id: Some(lec),
            slide_no: None,
            concept: Some(concept.into()),
        };
        let ids = s.add_cards(subj, "claude", &[card("a", "포인터"), card("b", "포인터"), card("c", "  while   조건 ")]).unwrap();
        let now = unix_now();
        let (t0, t2) = (now - 3 * 86_400, now - 86_400);
        for id in &ids {
            s.review_card(*id, 3, t0).unwrap();
        }
        // a: 이틀 뒤 복습에서 잊음 → 같은 날 다시 맞혀도 약함 / b: 이틀 뒤 기억 / c: 첫 학습만 (집계 안 함)
        s.review_card(ids[0], 1, t2).unwrap();
        s.review_card(ids[0], 3, t2 + 600).unwrap();
        s.review_card(ids[1], 3, t2).unwrap();
        let q = |concept: &str| NewQuestion {
            kind: "short".into(),
            level: None,
            stem: "q".into(),
            choices: vec![],
            answer: "a".into(),
            explanation: "e".into(),
            lecture_id: None,
            slide_no: None,
            concept: Some(concept.into()),
        };
        let z = s.add_quiz(subj, Some(lec), "퀴즈", "claude", &[q("while 조건"), q("포인터"), q("참조")]).unwrap();
        let qs = s.questions(z).unwrap();
        s.add_attempt(qs[0].id, false, "", false, now).unwrap();
        s.add_attempt(qs[1].id, true, "", false, now).unwrap();
        // 참조: 13시간 전에 틀리고 지금 맞힘 → 회복, 처음 풀이는 틀림
        s.add_attempt(qs[2].id, false, "", false, now - 13 * 3600).unwrap();
        s.add_attempt(qs[2].id, true, "", false, now).unwrap();
        let p = s.progress(subj).unwrap();
        assert_eq!((p.cards, p.questions, p.attempted, p.correct), (3, 3, 3, 1), "정답률은 처음 풀이 기준");
        assert_eq!(p.due, p.upcoming_7d[0]);
        assert!(p.upcoming_7d.iter().sum::<i64>() <= 3);
        assert_eq!((p.lectures[0].cards, p.lectures[0].questions, p.lectures[0].attempted, p.lectures[0].correct), (3, 3, 3, 1));
        // while 조건: 문항 1 틀림 → (1+1)/(1+2) / 포인터: 문항 1 맞음 + 카드 a 약함·b 기억 → 2/5 / 참조: 회복 → 1/3
        let names: Vec<_> = p.concepts.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["while 조건", "포인터", "참조"], "공백 정리된 이름, 약한 순");
        assert_eq!(p.concepts[1], ConceptStat { name: "포인터".into(), questions: 1, wrong_questions: 0, cards: 2, again_cards: 1 });
        assert_eq!(p.concepts[2].wrong_questions, 0);
        assert_eq!(s.wrong_questions(subj, Some("while 조건")).unwrap().len(), 1, "개념으로 좁힌 틀린 문항");
        assert!(s.wrong_questions(subj, Some("포인터")).unwrap().is_empty());
    }

    #[test]
    fn daily_limits_cap_new_and_review_cards() {
        let s = Store::open(Path::new(":memory:")).unwrap();
        let subj = s.ensure_subject("C++").unwrap();
        let card = |f: &str| NewCard { kind: "qa".into(), front: f.into(), back: "a".into(), lecture_id: None, slide_no: None, concept: None };
        let ids = s.add_cards(subj, "user", &(0..6).map(|i| card(&format!("q{i}"))).collect::<Vec<_>>()).unwrap();
        // 사흘 전 두 장 학습 → 오늘 복습 대상(알맞음 3일)
        let past = unix_now() - 3 * 86_400 - 60;
        s.review_card(ids[0], 3, past).unwrap();
        s.review_card(ids[1], 3, past).unwrap();
        assert_eq!(s.cards(subj, true).unwrap().len(), 6, "한도 없으면 전부");
        s.set_limits(subj, Some(2), Some(1)).unwrap();
        let due = s.cards(subj, true).unwrap();
        assert_eq!((due.iter().filter(|c| c.reps == 0).count(), due.iter().filter(|c| c.reps > 0).count()), (2, 1));
        assert_eq!(s.list_subjects().unwrap()[0].due, 3, "과목 목록 수도 한도 적용");
        // 새 카드 하나를 오늘 보고 "다시" → 한도와 상관없이 남고, 새 카드 몫은 하나 줄어든다
        let new_one = due.iter().find(|c| c.reps == 0).unwrap().id;
        s.review_card(new_one, 1, unix_now()).unwrap();
        let due = s.cards(subj, true).unwrap();
        assert!(due.iter().any(|c| c.id == new_one));
        assert_eq!(due.iter().filter(|c| c.reps == 0).count(), 1);
        s.set_limits(subj, None, None).unwrap();
        assert_eq!(s.list_subjects().unwrap()[0].new_per_day, None);
    }

    #[test]
    fn digests_upsert_per_slide() {
        let s = Store::open(Path::new(":memory:")).unwrap();
        let lec = s.upsert_lecture("5주차", "a", "h", "video").unwrap();
        s.set_digest(lec, 1, "- 첫 정리").unwrap();
        s.set_digest(lec, 1, " - 다시 정리 ").unwrap();
        s.set_digest(lec, 2, "- 둘째").unwrap();
        let d = s.digests(lec).unwrap();
        assert_eq!((d.len(), d[&1].as_str()), (2, "- 다시 정리"), "같은 슬라이드는 덮어쓴다");
    }

    #[test]
    fn exams_scope_cards_questions_and_guides() {
        let mut s = Store::open(Path::new(":memory:")).unwrap();
        let subj = s.ensure_subject("C++").unwrap();
        let l1 = s.upsert_lecture("1주차", "a", "h1", "video").unwrap();
        let l2 = s.upsert_lecture("2주차", "b", "h2", "video").unwrap();
        s.set_subject(l1, Some("C++")).unwrap();
        s.set_subject(l2, Some("C++")).unwrap();
        let card = |f: &str, l: i64| NewCard { kind: "qa".into(), front: f.into(), back: "a".into(), lecture_id: Some(l), slide_no: None, concept: None };
        s.add_cards(subj, "claude", &[card("a", l1), card("b", l2), card("c", l2)]).unwrap();
        let q = NewQuestion {
            kind: "short".into(),
            level: None,
            stem: "q".into(),
            choices: vec![],
            answer: "a".into(),
            explanation: "e".into(),
            lecture_id: Some(l1),
            slide_no: None,
            concept: None,
        };
        s.add_quiz(subj, None, "퀴즈", "claude", &[q]).unwrap();
        let mid = s.add_exam(subj, " 중간고사 ", Some("2026-12-10"), &[l1]).unwrap();
        let fin = s.add_exam(subj, "기말고사", None, &[l1, l2]).unwrap();
        let ex = s.exams(Some(subj), None).unwrap();
        assert_eq!(ex.iter().map(|e| e.id).collect::<Vec<_>>(), [mid, fin], "날짜 있는 시험 먼저");
        assert_eq!((ex[0].name.as_str(), ex[0].cards, ex[0].questions), ("중간고사", 1, 1));
        assert_eq!((ex[1].cards, ex[1].lectures.len()), (3, 2));
        assert_eq!(s.exam_cards(fin).unwrap().len(), 3);
        assert_eq!(s.exam_questions(mid).unwrap().len(), 1);
        let n = s.add_note(subj, None, "guide", "중간 대비", "## 범위", "claude").unwrap();
        s.set_note_exam(n, Some(mid)).unwrap();
        assert_eq!(s.exams(None, Some(mid)).unwrap()[0].guides, 1);
        s.update_exam(mid, "중간고사", Some("2026-12-11"), &[l2]).unwrap();
        assert_eq!(s.exam_cards(mid).unwrap().len(), 2, "범위를 바꾸면 카드도 바뀐다");
        s.delete_exam(mid).unwrap();
        assert_eq!(s.note(n).unwrap().unwrap().exam_id, None, "시험을 지워도 자료는 남는다");
    }

    #[test]
    fn materials_per_subject_and_cascade() {
        let s = Store::open(Path::new(":memory:")).unwrap();
        let a = s.ensure_subject("미분방정식").unwrap();
        let b = s.ensure_subject("객체지향").unwrap();
        let m1 = s.add_material(a, "강의노트(1장)_채색", "C:/m/1.pdf", 100).unwrap();
        let m2 = s.add_material(a, "강의노트(2장)_채색", "C:/m/2.pdf", 200).unwrap();
        s.add_material(b, "Lab", "C:/m/lab.pdf", 5).unwrap();
        assert_eq!(s.materials(a).unwrap().iter().map(|m| m.id).collect::<Vec<_>>(), [m2, m1], "최근 먼저, 과목별");
        assert_eq!(s.material(m1).unwrap().unwrap().title, "강의노트(1장)_채색");
        s.delete_material(m1).unwrap();
        assert!(s.material(m1).unwrap().is_none());
        s.delete_subject(a).unwrap();
        assert!(s.materials(a).unwrap().is_empty(), "과목을 지우면 자료 기록도");
        assert_eq!(s.materials(b).unwrap().len(), 1);
    }

    #[test]
    fn queue_order_claim_and_move() {
        let mut s = Store::open(Path::new(":memory:")).unwrap();
        let l = |n: &str| s.upsert_lecture(n, n, n, "video").unwrap();
        let (la, lb, lc) = (l("a"), l("b"), l("c"));
        let (a, b, c) = (s.add_job(la, "{}").unwrap(), s.add_job(lb, "{}").unwrap(), s.add_job(lc, "{}").unwrap());
        let order = |s: &Store| s.queue().unwrap().iter().map(|r| r.id).collect::<Vec<_>>();
        assert_eq!(order(&s), [a, b, c], "들어온 순서");
        assert!(s.move_job(c, -1).unwrap());
        assert_eq!(order(&s), [a, c, b], "한 칸 앞");
        assert!(s.move_job(a, 1).unwrap());
        assert_eq!(order(&s), [c, a, b], "한 칸 뒤");
        assert!(s.move_job(b, 0).unwrap());
        assert_eq!(order(&s), [b, c, a], "맨 앞");
        assert!(!s.move_job(b, -1).unwrap(), "맨 앞은 더 못 간다");
        assert!(!s.move_job(a, 1).unwrap(), "맨 뒤는 더 못 간다");
        assert_eq!(s.next_queued().unwrap().unwrap().0, b);
        assert!(s.claim_job(b).unwrap());
        assert!(!s.claim_job(b).unwrap(), "두 번 차지 못 함");
        s.set_job(c, "cancelled", None).unwrap();
        assert!(!s.claim_job(c).unwrap(), "취소된 작업은 차지 못 함");
        assert_eq!(order(&s), [b, a], "실행 중이 맨 앞, 취소는 빠짐");
        assert_eq!(s.queue().unwrap()[0].status, "running");
        assert_eq!(s.interrupt_running().unwrap(), 1, "켤 때 실행 중이던 것은 중단");
        assert_eq!(s.job_row(b).unwrap().unwrap().0, "error");
        assert_eq!(s.next_queued().unwrap().unwrap().0, a, "대기 중은 이어서");
    }

    #[test]
    fn recent_jobs_only_finished() {
        let s = Store::open(Path::new(":memory:")).unwrap();
        let l = s.upsert_lecture("1주차", "a.mp4", "h1", "video").unwrap();
        let (a, b, c, d) = (s.add_job(l, "{}").unwrap(), s.add_job(l, "{}").unwrap(), s.add_job(l, "{}").unwrap(), s.add_job(l, "{}").unwrap());
        s.set_job(a, "done", None).unwrap();
        s.set_job(b, "error", Some("모델 없음")).unwrap();
        s.set_job(c, "cancelled", None).unwrap();
        s.set_job(d, "running", None).unwrap();
        let r = s.recent_jobs(10).unwrap();
        let mut ids: Vec<i64> = r.iter().map(|j| j.id).collect();
        ids.sort();
        assert_eq!(ids, [a, b, c], "실행 중은 빠진다");
        assert_eq!(r.iter().find(|j| j.id == b).unwrap().error.as_deref(), Some("모델 없음"));
        assert_eq!(r[0].title, "1주차");
        assert_eq!(s.recent_jobs(1).unwrap().len(), 1);
    }

    #[test]
    fn exam_pulls_reviews_before_eve() {
        let s = Store::open(Path::new(":memory:")).unwrap();
        let subj = s.ensure_subject("자료구조").unwrap();
        let l1 = s.upsert_lecture("1주차", "a.mp4", "h1", "video").unwrap();
        let l2 = s.upsert_lecture("2주차", "b.mp4", "h2", "video").unwrap();
        s.set_subject(l1, Some("자료구조")).unwrap();
        s.set_subject(l2, Some("자료구조")).unwrap();
        let card = |f: &str, l: i64| NewCard { kind: "qa".into(), front: f.into(), back: "답".into(), lecture_id: Some(l), slide_no: None, concept: None };
        let ids = s.add_cards(subj, "claude", &[card("범위 안", l1), card("범위 밖", l2), card("쉬운 카드", l1)]).unwrap();
        let now = unix_now();
        // 시험은 오늘부터 5일 뒤 (현지 날짜), 전날 0시 = eve
        let date: String = s.conn.query_row("SELECT date('now', 'localtime', '+5 day')", [], |r| r.get(0)).unwrap();
        let eve: i64 = s.conn.query_row("SELECT CAST(strftime('%s', ?1, '-1 day', 'utc') AS INTEGER)", [&date], |r| r.get(0)).unwrap();
        // 시험 전에 이미 '쉬움'으로 먼 날로 잡힌 카드 → 시험을 만들면 전날로 당겨진다
        let far = s.review_card(ids[2], 4, now).unwrap().unwrap();
        assert!(far > eve);
        s.add_exam(subj, "중간고사", Some(&date), &[l1]).unwrap();
        assert_eq!(s.card(ids[2]).unwrap().unwrap().due, eve, "시험을 만들면 범위 카드의 먼 복습을 전날로");
        s.conn.execute("UPDATE cards SET due = ?2 WHERE id = ?1", params![ids[2], eve + 86_400 * 9]).unwrap();
        assert_eq!(s.pull_before_exams(now).unwrap(), 1, "켤 때 다시 맞춘다");
        assert_eq!(s.card(ids[2]).unwrap().unwrap().due, eve);
        assert_eq!(s.exam_cap(Some(l1), now).unwrap(), Some(eve));
        assert_eq!(s.exam_cap(Some(l2), now).unwrap(), None, "범위 밖 회차");
        assert_eq!(s.exam_cap(Some(l1), eve).unwrap(), None, "전날이 되면 더 당기지 않는다");
        let due = s.review_card(ids[0], 4, now).unwrap().unwrap();
        assert_eq!(due, eve, "쉬움(며칠 뒤)도 시험 전날을 넘지 않는다");
        let again = s.review_card(ids[0], 1, now).unwrap().unwrap();
        assert_eq!(again - now, fsrs::RELEARN_SECS, "다시(10분)는 그대로");
        assert!(s.review_card(ids[1], 4, now).unwrap().unwrap() > eve, "범위 밖은 그대로");
        let c = s.card(ids[0]).unwrap().unwrap();
        assert!(c.preview(now, Some(eve)).iter().all(|&x| now + x <= eve), "버튼 간격도 전날까지");
    }

    #[test]
    fn canvas_items_replace_keep_downloads() {
        let mut s = Store::open(Path::new(":memory:")).unwrap();
        let subj = s.ensure_subject("게임프로그래밍입문").unwrap();
        s.set_canvas_course(subj, Some(99424)).unwrap();
        let file = |id: i64, t: &str| CanvasItem {
            kind: "file".into(),
            canvas_id: id,
            title: t.into(),
            body: String::new(),
            at: Some("2026-11-20T00:00:00Z".into()),
            due_at: None,
            url: Some("https://x/files/1".into()),
            size: Some(10),
            local_path: None,
        };
        s.replace_canvas_items(subj, "file", &[file(1, "1주차.pdf"), file(2, "2주차.pdf")]).unwrap();
        s.set_canvas_file_path(subj, 1, "C:/lecnote/canvas/1주차.pdf").unwrap();
        s.replace_canvas_items(subj, "file", &[file(1, "1주차.pdf"), file(3, "3주차.pdf")]).unwrap();
        let items = s.canvas_items(subj, Some("file")).unwrap();
        assert_eq!(items.len(), 2, "다시 동기화하면 없어진 파일은 빠진다");
        assert_eq!(items.iter().find(|i| i.canvas_id == 1).unwrap().local_path.as_deref(), Some("C:/lecnote/canvas/1주차.pdf"), "받은 경로는 남는다");
        let sub = &s.list_subjects().unwrap()[0];
        assert_eq!(sub.canvas_course, Some(99424));
        assert!(sub.canvas_synced.is_some());
        let item = |kind: &str, id: i64, at: Option<&str>, due: Option<&str>| CanvasItem {
            kind: kind.into(),
            canvas_id: id,
            title: format!("{kind}{id}"),
            body: String::new(),
            at: at.map(Into::into),
            due_at: due.map(Into::into),
            url: None,
            size: None,
            local_path: None,
        };
        s.replace_canvas_items(subj, "assignment", &[item("assignment", 10, Some("2026-11-01T00:00:00Z"), Some("2026-12-05T14:59:00Z")), item("assignment", 11, None, None)]).unwrap();
        s.replace_canvas_items(subj, "event", &[item("event", 20, Some("2026-12-01T01:00:00Z"), None)]).unwrap();
        s.add_exam(subj, "기말고사", Some("2026-12-15"), &[]).unwrap();
        s.add_exam(subj, "날짜 미정", None, &[]).unwrap();
        let cal = s.calendar().unwrap();
        assert_eq!(
            cal.iter().map(|e| (e.kind.as_str(), e.at.as_str())).collect::<Vec<_>>(),
            [("event", "2026-12-01T01:00:00Z"), ("assignment", "2026-12-05T14:59:00Z"), ("exam", "2026-12-15")],
            "마감 없는 과제·날짜 없는 시험은 빠지고 시각 순"
        );
        assert_eq!(cal[0].subject, "게임프로그래밍입문");
        let other = s.ensure_subject("미분방정식").unwrap();
        s.replace_canvas_items(subj, "announcement", &[item("announcement", 30, Some("2026-11-20T00:00:00Z"), None)]).unwrap();
        s.replace_canvas_items(other, "announcement", &[item("announcement", 31, Some("2026-11-25T00:00:00Z"), None), item("announcement", 32, None, None)]).unwrap();
        let ann = s.recent_announcements(2).unwrap();
        assert_eq!(ann.iter().map(|a| (a.canvas_id, a.subject.as_str())).collect::<Vec<_>>(), [(31, "미분방정식"), (30, "게임프로그래밍입문")], "전 과목, 최근 먼저, 시각 없는 공지는 뒤");
        s.set_canvas_course(subj, None).unwrap();
        assert!(s.canvas_items(subj, None).unwrap().is_empty(), "연결을 끊으면 가져온 항목도 지운다");
    }

    #[test]
    fn notes_store_and_cascade() {
        let s = Store::open(Path::new(":memory:")).unwrap();
        let subj = s.ensure_subject("C++").unwrap();
        let lec = s.upsert_lecture("5주차", "a", "h", "video").unwrap();
        s.set_subject(lec, Some("C++")).unwrap();
        let a = s.add_note(subj, Some(lec), "summary", " 5주차 요약 ", "## 제어문\n- if", "claude").unwrap();
        let b = s.add_note(subj, None, "map", "개념도", "```mermaid\ngraph LR\nA-->|선택|B\n```", "claude").unwrap();
        let ns = s.notes(subj).unwrap();
        assert_eq!(ns.iter().map(|n| n.id).collect::<Vec<_>>(), [b, a], "최근 먼저");
        assert_eq!((ns[1].title.as_str(), ns[1].lecture_no), ("5주차 요약", Some(1)));
        s.delete_note(b).unwrap();
        assert!(s.note(b).unwrap().is_none());
        s.delete_subject(subj).unwrap();
        assert!(s.note(a).unwrap().is_none(), "과목을 지우면 노트도 지워짐");
    }

    #[test]
    fn same_media_hash_reuses_lecture() {
        let s = Store::open(Path::new(":memory:")).unwrap();
        let a = s.upsert_lecture("t", "C:/a.mp4", "h1", "video").unwrap();
        let b = s.upsert_lecture("t", "D:/moved.mp4", "h1", "video").unwrap();
        let c = s.upsert_lecture("t2", "C:/b.mp4", "h2", "video").unwrap();
        assert_eq!(a, b);
        assert_ne!(a, c);
    }
}
