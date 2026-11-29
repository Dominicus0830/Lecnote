// 대시보드: 오늘(과목별 복습, 주 동작 하나) + 과목 표(회차·카드·오늘 복습·다음 일정). 2주 안 일정·최근 공지는 오른쪽 패널(Soon, Notices)
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { errText, getJson, type Announcement, type CalEvent, type Subject } from '@/lib/api'
import { localDay, localTime, subjectColor, upcoming } from '@/lib/calendar'
import { dday } from '@/lib/format'
import { IMPORTANT } from './CanvasTab'
import type { Tab } from './Subject'

const SOON_DAYS = 14
export const KIND: Record<CalEvent['kind'], string> = { exam: '시험', assignment: '마감', event: '일정' }
/** 일정을 누르면 갈 과목 메뉴 */
export const tabOf = (e: CalEvent): Tab => (e.kind === 'exam' ? 'exams' : 'canvas')
const mmdd = (at: string) => localDay(at).slice(5).replace('-', '.')

/** 전 과목 일정 (대시보드·캘린더·오른쪽 패널 공용). 동기화 뒤 창을 다시 보면 새로 읽는다 */
export function useCalendar() {
  const [events, setEvents] = useState<CalEvent[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const f = () => getJson<CalEvent[]>('/calendar').then(setEvents, (e) => setError(errText(e)))
    f()
    window.addEventListener('focus', f)
    return () => window.removeEventListener('focus', f)
  }, [])
  return { events, error }
}

export const Dot = ({ color }: { color: string }) => <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: color }} />

type Open = (subject: number, tab?: Tab) => void

/** 아직 남은 일정 (시험은 그날 끝까지) */
const leftOf = (events: CalEvent[] | null, now = new Date()) => (events ?? []).filter((e) => upcoming(e, now))

export function Dashboard({ subjects, onOpen, onReview }: { subjects: Subject[]; onOpen: Open; onReview: (subject: number) => void }) {
  const { events } = useCalendar()
  const ids = subjects.map((s) => s.id)
  const left = leftOf(events)
  const due = subjects.filter((s) => s.due > 0)
  const next = (id: number) => left.find((e) => e.subject_id === id)
  const th = 'h-8 px-2 text-left text-xs font-normal text-muted-foreground'
  const num = 'px-2 text-right font-mono'
  return (
    <div className="mx-auto flex max-w-[1080px] flex-col gap-8 p-8">
      <div className="flex items-baseline gap-3">
        <h1 className="text-xl font-semibold">대시보드</h1>
        <span className="text-muted-foreground">{new Date().toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' })}</span>
      </div>
      <section>
        <h2 className="mb-2 text-xs text-muted-foreground">오늘</h2>
        {due.length === 0 ? (
          <p className="text-muted-foreground">오늘 복습할 카드가 없습니다.</p>
        ) : (
          <ul>
            {due.map((s, i) => (
              <li key={s.id} className="flex h-12 items-center gap-3 border-b">
                <Dot color={subjectColor(ids, s.id)} />
                <span className="min-w-0 flex-1 truncate">
                  복습할 카드 <span className="font-mono">{s.due}</span>장 <span className="text-xs text-muted-foreground">· {s.name}</span>
                </span>
                {/* 강조색은 첫 줄 하나만 (P2) */}
                <Button size="sm" variant={i === 0 ? 'default' : 'outline'} onClick={() => onReview(s.id)}>
                  복습 시작
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h2 className="mb-2 text-xs text-muted-foreground">과목</h2>
        {!subjects.length && <p className="text-muted-foreground">과목이 없습니다. 사이드바에서 만들거나 Canvas에서 가져오세요.</p>}
        {subjects.length > 0 && (
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b">
                <th className={th}>과목</th>
                <th className={th + ' text-right'}>회차</th>
                <th className={th + ' text-right'}>카드</th>
                <th className={th + ' text-right'}>오늘 복습</th>
                <th className={th}>다음 일정</th>
              </tr>
            </thead>
            <tbody>
              {subjects.map((s) => {
                const e = next(s.id)
                return (
                  <tr
                    key={s.id}
                    tabIndex={0}
                    className="h-10 cursor-pointer border-b hover:bg-muted/60"
                    onClick={() => onOpen(s.id)}
                    onKeyDown={(k) => k.key === 'Enter' && onOpen(s.id)}
                  >
                    <td className="px-2">
                      <span className="flex items-center gap-2">
                        <Dot color={subjectColor(ids, s.id)} />
                        <span className="truncate">{s.name}</span>
                      </span>
                    </td>
                    <td className={num}>{s.lectures}</td>
                    <td className={num}>{s.cards}</td>
                    <td className={`${num} ${s.due ? '' : 'text-muted-foreground'}`}>{s.due}</td>
                    <td className="px-2">
                      {e ? (
                        <span className="truncate">
                          {KIND[e.kind]} {e.kind === 'exam' ? <span className="font-mono text-muted-foreground">{dday(e.at)}</span> : <span className="font-mono">{mmdd(e.at)}</span>} {e.title}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">없음</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  )
}

/** 오른쪽 패널: 2주 안 시험·마감·일정 (전 과목) */
export function Soon({ subjects, onOpen }: { subjects: Subject[]; onOpen: Open }) {
  const { events, error } = useCalendar()
  const ids = subjects.map((s) => s.id)
  const now = new Date()
  const limit = new Date(now.getFullYear(), now.getMonth(), now.getDate() + SOON_DAYS).getTime()
  const soon = leftOf(events, now).filter((e) => new Date(localDay(e.at) + 'T00:00').getTime() < limit)
  return (
    <section>
      <h3 className="mb-1 flex h-7 items-center text-sm font-medium">2주 안 일정</h3>
      {error && <p className="text-xs text-destructive">일정을 불러오지 못했습니다. {error}</p>}
      {events && !soon.length && <p className="text-xs text-muted-foreground">2주 안에 일정이 없습니다.</p>}
      {soon.map((e) => (
        <button key={`${e.kind}${e.id}`} className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-muted/60" onClick={() => onOpen(e.subject_id, tabOf(e))}>
          <span className="w-10 shrink-0 font-mono text-xs text-muted-foreground">{mmdd(e.at)}</span>
          <Dot color={subjectColor(ids, e.subject_id)} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{e.title}</span>
            <span className="truncate text-xs text-muted-foreground">
              {KIND[e.kind]} · {e.subject}
              {localTime(e.at) && <span className="font-mono"> · {localTime(e.at)}</span>}
            </span>
          </span>
        </button>
      ))}
    </section>
  )
}

/** 오른쪽 패널: 전 과목 최근 Canvas 공지 (시험·범위·휴강은 굵게) */
export function Notices({ subjects, onOpen }: { subjects: Subject[]; onOpen: Open }) {
  const [news, setNews] = useState<Announcement[]>([])
  useEffect(() => {
    getJson<Announcement[]>('/canvas/announcements?limit=8').then(setNews, () => {})
  }, [])
  if (!news.length) return null
  const ids = subjects.map((s) => s.id)
  return (
    <section>
      <h3 className="mb-1 flex h-7 items-center text-sm font-medium">최근 공지</h3>
      {news.map((a) => (
        <button key={a.canvas_id} title={a.preview} className="flex w-full items-start gap-2 rounded-md px-2 py-1 text-left hover:bg-muted/60" onClick={() => onOpen(a.subject_id, 'canvas')}>
          <span className="w-10 shrink-0 pt-0.5 font-mono text-xs text-muted-foreground">{a.at ? mmdd(a.at) : '–'}</span>
          <span className="flex pt-1.5">
            <Dot color={subjectColor(ids, a.subject_id)} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className={`truncate ${IMPORTANT.test(a.title + a.preview) ? 'font-semibold' : ''}`}>{a.title}</span>
            <span className="truncate text-xs text-muted-foreground">{a.subject}</span>
          </span>
        </button>
      ))}
    </section>
  )
}
