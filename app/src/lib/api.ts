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

export type Subject = { id: number; name: string; lectures: number; created_at: string }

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
