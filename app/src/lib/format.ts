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

/** 간격(초) → "10분", "3일", "2개월", "1.5년" (복습 버튼) */
export function span(secs: number) {
  const d = secs / 86400
  if (d < 1) return secs < 3600 ? `${Math.max(1, Math.round(secs / 60))}분` : `${Math.round(secs / 3600)}시간`
  if (d < 30) return `${Math.round(d)}일`
  if (d < 365) return `${Math.round(d / 30)}개월`
  return `${(d / 365).toFixed(1).replace(/\.0$/, '')}년`
}

/** 다음 복습(유닉스 초) → "오늘" 또는 "3일 뒤" (현지 날짜 기준) */
export function dueLabel(due: number, now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000
  const days = Math.floor((due - start) / 86400)
  return days <= 0 ? '오늘' : days === 1 ? '내일' : `${days}일 뒤`
}

/** cloze 앞면 "{{cin}}은 입력" → 글/빈칸 조각 */
export function clozeParts(front: string): { text: string; blank: boolean }[] {
  // [\s\S]: 서버는 줄바꿈이 든 빈칸도 받으므로 여기서도 가려야 한다
  return front.split(/(\{\{[\s\S]*?\}\})/).filter(Boolean).map((t) => (t.startsWith('{{') && t.endsWith('}}') ? { text: t.slice(2, -2).trim(), blank: true } : { text: t, blank: false }))
}

/** 카드 글: `코드`만 코드 조각으로, **굵게** 기호는 지운다 (카드는 마크다운 전체를 쓰지 않음) */
export function inlineParts(text: string): { text: string; code: boolean }[] {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .split(/(`[^`\n]+`)/)
    .filter(Boolean)
    .map((t) => (t.length > 2 && t.startsWith('`') && t.endsWith('`') ? { text: t.slice(1, -1), code: true } : { text: t, code: false }))
}

/** "2026-11-28 21:40:02"(DB는 현지 시각) → 오늘이면 "21:40", 아니면 날짜. toISOString은 UTC라 쓰지 않는다 */
export function when(s: string, now = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0')
  const today = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`
  return s.startsWith(today) ? s.slice(11, 16) : day(s)
}

/** 유닉스 초 → "11.29" (목록의 만든 날) */
export function mmdd(t: number) {
  const d = new Date(t * 1000)
  return `${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
}

/** 시험 날짜 "2026-12-10" → "D-11" / "오늘" / "지남" (현지 날짜 기준) */
export function dday(date: string, now = new Date()) {
  const [y, m, d] = date.split('-').map(Number)
  const days = Math.round((new Date(y, m - 1, d).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000)
  return days === 0 ? '오늘' : days > 0 ? `D-${days}` : '지남'
}
