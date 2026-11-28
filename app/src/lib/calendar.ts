// 캘린더·대시보드 계산: 현지 날짜 키, 달력 6주 칸, 날짜별 묶기, 과목 색
import type { CalEvent } from './api.ts'

const p2 = (n: number) => String(n).padStart(2, '0')
/** Date → "YYYY-MM-DD" (현지). toISOString은 UTC라 쓰지 않는다 */
export const ymd = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
/** 시험 날짜는 그대로, Canvas ISO 시각은 현지 날짜로 (KST 새벽 마감이 전날로 보이지 않게) */
export const localDay = (at: string) => (at.length === 10 ? at : ymd(new Date(at)))
/** 시각이 있으면 "23:59", 시험(날짜만)이면 null */
export const localTime = (at: string) => (at.length === 10 ? null : new Date(at).toTimeString().slice(0, 5))
/** 시험은 그날 끝까지, 나머지는 그 시각까지 아직 남았나 */
export const upcoming = (e: CalEvent, now = new Date()) => (e.at.length === 10 ? e.at >= ymd(now) : new Date(e.at).getTime() >= now.getTime())

/** 그 달을 덮는 6주(42칸), 일요일부터 */
export function monthGrid(year: number, month: number): Date[] {
  const first = new Date(year, month, 1)
  return Array.from({ length: 42 }, (_, i) => new Date(year, month, 1 - first.getDay() + i))
}

export function byDay(events: CalEvent[]) {
  const m = new Map<string, CalEvent[]>()
  for (const e of events) {
    const k = localDay(e.at)
    m.set(k, [...(m.get(k) ?? []), e])
  }
  return m
}

/** 과목 구분 색 (차트 계열처럼 뜻이 하나: 어느 과목인가). 밝은·어두운 테마 둘 다 읽히는 중간 톤 */
const HUES = ['#4f7cac', '#c0783a', '#7a68b0', '#3f9a8a', '#b5576b', '#8a8a3a', '#5d8f4e', '#a0667f']
export const subjectColor = (ids: number[], id: number) => HUES[Math.max(0, [...ids].sort((a, b) => a - b).indexOf(id)) % HUES.length]
