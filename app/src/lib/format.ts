// 시간, 크기, 날짜, 역할 이름 표기 (화면마다 같은 형식을 쓰려고)
import type { Role } from './api'

/** 초 → "1:38:03" 또는 "12:04" */
export function hms(s: number | null | undefined): string {
  if (s == null || !isFinite(s)) return '–'
  const t = Math.round(s)
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const sec = String(t % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

export function bytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`
  return `${Math.max(1, Math.round(n / 1e3))} KB`
}

/** "2026-11-28 16:40:02" → "11.28" (올해) 또는 "2025.11.28" */
export function day(s: string): string {
  const [y, m, d] = s.slice(0, 10).split('-')
  return y === String(new Date().getFullYear()) ? `${m}.${d}` : `${y}.${m}.${d}`
}

export const roleLabel: Record<Role, string> = {
  video: '영상',
  audio: '음성',
  slides: '슬라이드',
  textbook: '교재',
  exam: '기출',
  assignment: '과제',
  notes: '필기',
  code: '코드',
  other: '기타',
}

export const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p
