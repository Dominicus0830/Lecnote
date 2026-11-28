// daemon 호출 창구: Tauri 앱에선 Rust 명령(토큰은 Rust만 앎), 브라우저 미리보기(개발)에선 Vite 프록시 /api
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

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
}

export type JobEvent = {
  job: number
  stage: 'job' | 'audio' | 'stt' | 'slides' | 'match' | 'align'
  state: 'queued' | 'running' | 'progress' | 'segment' | 'cached' | 'done' | 'error'
  pct: number
  msg: string
}

export type Role = 'video' | 'audio' | 'slides' | 'textbook' | 'exam' | 'assignment' | 'notes' | 'code' | 'other'
export type Classified = { path: string; role: Role; size: number; pages: number | null; exists: boolean }

/** 작업 진행 이벤트 구독. 끝나면 스스로 멈춘다. 돌려준 함수로 취소. */
export function watchJob(job: number, on: (e: JobEvent) => void): () => void {
  if (isTauri) {
    let stop = () => {}
    let cancelled = false
    listen<JobEvent>('job-event', (e) => e.payload.job === job && on(e.payload)).then((un) => {
      if (cancelled) un()
      else stop = un
    })
    invoke('watch_job', { job }).catch((err) => on({ job, stage: 'job', state: 'error', pct: 0, msg: String(err) }))
    return () => {
      cancelled = true
      stop()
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
