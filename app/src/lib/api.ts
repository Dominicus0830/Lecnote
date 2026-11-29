// daemon 호출 창구: Tauri 앱에선 Rust 명령(토큰은 Rust만 앎), 브라우저 미리보기(개발)에선 Vite 프록시 /api
import { Channel, invoke } from '@tauri-apps/api/core'

export const isTauri = '__TAURI_INTERNALS__' in window

async function raw(method: string, path: string, body?: unknown): Promise<string> {
  if (isTauri) return invoke<string>('api', { method, path, body: body ?? null })
  const r = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const t = await r.text()
  if (!r.ok) throw new Error(t || `HTTP ${r.status}`)
  return t
}

/** 화면에 보일 에러 문장. "Error: " 접두어와 daemon 상태 코드("404 Not Found: ")를 뗀다 */
export const errText = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^Error:\s*/, '').replace(/^\d{3}[^:]*:\s*/, '')

export const getJson = async <T>(path: string) => JSON.parse(await raw('GET', path)) as T
export const postJson = async <T>(path: string, body: unknown) => JSON.parse(await raw('POST', path, body)) as T
export const patchJson = async <T>(path: string, body: unknown) => JSON.parse(await raw('PATCH', path, body)) as T
export const del = async (path: string) => void (await raw('DELETE', path))

export type Lecture = {
  id: number
  title: string
  kind: 'video' | 'audio'
  status: 'new' | 'processing' | 'ready' | 'error'
  subject: string | null
  slides: number
  corrected: number
  duration_s: number | null
  created_at: string
  last_job: number | null
  subject_id: number | null
  /** 과목 안 회차 번호 (1부터) */
  no: number | null
}

export type Subject = {
  id: number
  name: string
  lectures: number
  created_at: string
  cards: number
  /** 오늘 복습할 카드 (하루 한도 적용) */
  due: number
  /** 하루 새 카드 / 하루 복습 한도. null = 제한 없음 */
  new_per_day: number | null
  reviews_per_day: number | null
  /** 연결된 Canvas 과목 id, 마지막 동기화(현지 시각) */
  canvas_course: number | null
  canvas_synced: string | null
}
/** 시각은 유닉스 초. preview = 다시/어려움/알맞음/쉬움 다음 간격(초), 복습 목록에만 */
export type Card = {
  id: number
  subject_id: number
  lecture_id: number | null
  lecture_no: number | null
  slide_no: number | null
  kind: 'qa' | 'cloze'
  front: string
  back: string
  author: 'user' | 'claude'
  due: number
  reps: number
  lapses: number
  last_review: number | null
  preview?: [number, number, number, number]
}

export type JobEvent = {
  job: number
  stage: 'job' | 'audio' | 'stt' | 'slides' | 'match' | 'align'
  state: 'queued' | 'running' | 'progress' | 'segment' | 'cached' | 'done' | 'error'
  pct: number
  msg: string
  /** 발생 시각 (유닉스 ms, 0 = DB에서 복원) */
  t: number
  /** daemon 안 순번 (0 = DB에서 복원) */
  seq: number
}

/** <img>/<video>용 daemon 주소. Tauri는 lecnote 스킴(Rust가 토큰을 붙임), 브라우저 미리보기는 Vite 프록시 */
// ponytail: Windows WebView2 형식(http://<scheme>.localhost)만. macOS/Linux면 lecnote://localhost
export const fileUrl = (path: string) => (isTauri ? `http://lecnote.localhost${path}` : `/api${path}`)

export type Word = { text: string; p: number }
export type Utterance = { start_ms: number; end_ms: number; text: string; words: Word[] }
export type Corrected = { text: string; title: string | null; version: number; summary: string | null; notes: string | null }
export type ReaderSlide = {
  no: number
  start_s: number
  end_s: number
  title: string
  image: boolean
  page: { pdf: string; page: number } | null
  raw: string
  corrected: Corrected | null
  /** Claude가 만든 정리본 (마크다운 불릿). 없으면 null */
  digest: string | null
  utterances: Utterance[]
}
export type ReaderData = { id: number; title: string; kind: 'video' | 'audio'; has_media: boolean; slides: ReaderSlide[] }

export type Role = 'video' | 'audio' | 'slides' | 'textbook' | 'exam' | 'assignment' | 'notes' | 'code' | 'other'
export type Classified = { path: string; role: Role; size: number; pages: number | null; exists: boolean }

/** 작업 진행 이벤트 구독. 끝나면 스스로 멈춘다. 돌려준 함수로 취소. */
export function watchJob(job: number, on: (e: JobEvent) => void): () => void {
  if (isTauri) {
    // 구독마다 전용 채널: 이전 화면의 구독 이벤트가 섞이지 않는다
    let live = true
    const ch = new Channel<JobEvent>()
    ch.onmessage = (e) => live && on(e)
    invoke('watch_job', { job, onEvent: ch }).catch((err) => live && on({ job, stage: 'job', state: 'error', pct: 0, msg: errText(err), t: Date.now(), seq: 0 }))
    return () => {
      live = false
      invoke('unwatch', { id: ch.id }).catch(() => {})
    }
  }
  const es = new EventSource(`/api/jobs/${job}/events`)
  es.onmessage = (m) => {
    const e = JSON.parse(m.data) as JobEvent
    on(e)
    if (e.stage === 'job' && (e.state === 'done' || e.state === 'error')) es.close()
  }
  return () => es.close()
}

export type Chat = {
  id: number
  subject_id: number
  lecture_id: number | null
  lecture_title: string | null
  title: string
  tokens_in: number
  tokens_out: number
  last_active_at: string
  /** Claude Code 프로세스가 떠 있음 / 답하는 중 */
  running: boolean
  busy: boolean
  /** 웹 검색 허용 (학습 자료 만들기 대화) */
  web: boolean
}
export type ChatMessage = { id: number; role: 'user' | 'assistant' | 'tool' | 'error' | 'info'; text: string; meta: { name: string; input: string; ok: boolean } | null; created_at: string }
export type ChatEvent =
  | { chat: number; kind: 'text'; data: { text: string } }
  | { chat: number; kind: 'tool'; data: { id: string; name: string; input: string } }
  | { chat: number; kind: 'tool_done'; data: { id: string; ok: boolean } }
  | { chat: number; kind: 'message'; data: { id: number; text: string } }
  | { chat: number; kind: 'done'; data: { tokens_in: number; tokens_out: number } }
  | { chat: number; kind: 'error'; data: { text: string } }
  | { chat: number; kind: 'stopped'; data?: { busy: boolean } }

/** 대화 실시간 이벤트 구독. 돌려준 함수로 끊는다 */
export function watchChat(chat: number, on: (e: ChatEvent) => void): () => void {
  if (isTauri) {
    let live = true
    const ch = new Channel<ChatEvent>()
    ch.onmessage = (e) => live && on(e)
    invoke('watch_chat', { chat, onEvent: ch }).catch((err) => live && on({ chat, kind: 'error', data: { text: errText(err) } }))
    return () => {
      live = false
      // Rust 쪽 SSE 읽기도 멈춘다 (안 그러면 daemon 연결이 화면 수만큼 쌓인다)
      invoke('unwatch', { id: ch.id }).catch(() => {})
    }
  }
  const es = new EventSource(`/api/chats/${chat}/events`)
  es.onmessage = (m) => on(JSON.parse(m.data) as ChatEvent)
  return () => es.close()
}

/** 퀴즈 목록 한 줄. attempted = 한 번이라도 푼 문항, correct = 마지막 풀이가 맞은 문항 */
export type Quiz = {
  id: number
  lecture_id: number | null
  lecture_no: number | null
  title: string
  author: 'user' | 'claude'
  created_at: number
  questions: number
  attempted: number
  correct: number
}
/** mcq의 answer는 정답 선지 번호(1부터), short는 모범 답안 */
export type Question = {
  id: number
  quiz_id: number
  kind: 'mcq' | 'short'
  level: string | null
  stem: string
  choices: string[]
  answer: string
  explanation: string
  lecture_id: number | null
  lecture_no: number | null
  slide_no: number | null
  last_correct: boolean | null
}

/** 개념별 결과. wrong_questions = 틀린 문항 목록에 있는 문항(12시간 규칙), again_cards = 하루 이상 지난 복습에서 마지막에 "다시" */
export type ConceptStat = { name: string; questions: number; wrong_questions: number; cards: number; again_cards: number }
/** attempted·correct는 처음 풀 때 기준 */
export type LectureProgress = { id: number; no: number | null; title: string; slides: number; corrected: number; cards: number; questions: number; attempted: number; correct: number }
export type Progress = {
  cards: number
  /** 오늘 복습할 카드 (= upcoming_7d[0]) */
  due: number
  /** 앞으로 7일 복습 예정, 0칸 = 오늘(밀린 카드 포함) */
  upcoming_7d: number[]
  /** 전체 문항 / 푼 문항 / 처음 풀 때 맞힌 문항 */
  questions: number
  attempted: number
  correct: number
  lectures: LectureProgress[]
  /** 약한 순 (표본이 적으면 덜 약하게: (틀림+1)/(전체+2)) */
  concepts: ConceptStat[]
}

/** 개념에서 지금 틀린 것으로 남은 수 */
export const weakCount = (c: ConceptStat) => c.wrong_questions + c.again_cards
/** 개념의 틀린 비율 (0~1), 표시용 */
export const weakRate = (c: ConceptStat) => weakCount(c) / Math.max(1, c.questions + c.cards)

/** 학습 노트: summary(요약) | map(Mermaid 개념도). body는 마크다운 */
export type Note = {
  id: number
  subject_id: number
  lecture_id: number | null
  lecture_no: number | null
  kind: 'summary' | 'map' | 'guide'
  title: string
  body: string
  author: 'user' | 'claude'
  created_at: number
  /** 시험 대비 학습 자료면 그 시험 */
  exam_id: number | null
}

/** 시험: 범위 = 회차 id. cards·questions = 범위 안 수, guides = 이 시험의 학습 자료 수 */
export type Exam = { id: number; subject_id: number; name: string; date: string | null; lectures: number[]; cards: number; questions: number; guides: number }

/** Canvas에서 가져온 항목 (받기 주소는 오지 않음) */
export type CanvasItem = {
  kind: 'announcement' | 'assignment' | 'file' | 'syllabus' | 'event'
  canvas_id: number
  title: string
  body: string
  at: string | null
  due_at: string | null
  size: number | null
  local_path: string | null
}
/** 캘린더 한 칸: exam은 at = "YYYY-MM-DD"(현지), assignment(마감)·event(Canvas 일정)는 ISO(UTC). id = 시험 id 또는 Canvas id */
/** 과목 자료 (사용자가 넣은 파일). added_at은 현지 "YYYY-MM-DD HH:MM:SS" */
export type Material = { id: number; subject_id: number; title: string; path: string; size: number; added_at: string }
/** 대기열 한 줄: 실행 중(stage·pct 있음) 또는 대기 중, 처리될 순서대로 */
export type QueueRow = { id: number; lecture_id: number; title: string; status: 'running' | 'queued'; stage: string | null; pct: number | null }
/** 끝난 처리 작업. status: done | error | cancelled, updated_at은 UTC "YYYY-MM-DD HH:MM:SS" */
export type JobRow = { id: number; lecture_id: number; title: string; status: 'done' | 'error' | 'cancelled'; error: string | null; updated_at: string }
export type CalEvent = { subject_id: number; subject: string; kind: 'exam' | 'assignment' | 'event'; title: string; at: string; id: number }
/** 대시보드 최근 공지 (preview = 본문 앞 200자) */
export type Announcement = { subject_id: number; subject: string; canvas_id: number; title: string; preview: string; at: string | null }
export type CanvasStatus = { connected: boolean; base: string; user: string | null; default_base: string }
export type CanvasCourse = { id: number; name: string; term: string | null; code: string | null }
