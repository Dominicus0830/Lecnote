// 대시보드: 과목 카드(회차·카드·오늘 복습·다음 시험·다음 마감) + 오른쪽 "할 일"(전 과목 복습과 2주 안 시험·마감·일정)·최근 Canvas 공지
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

/** 전 과목 일정 (대시보드·캘린더 공용). 동기화 뒤 창을 다시 보면 새로 읽는다 */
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

type Props = { subjects: Subject[]; onOpen: (subject: number, tab?: Tab) => void; onReview: (subject: number) => void }

export function Dashboard({ subjects, onOpen, onReview }: Props) {
  const { events, error } = useCalendar()
  const [news, setNews] = useState<Announcement[]>([])
  useEffect(() => {
    getJson<Announcement[]>('/canvas/announcements?limit=8').then(setNews, () => {})
  }, [])
  const ids = subjects.map((s) => s.id)
  const now = new Date()
  const left = (events ?? []).filter((e) => upcoming(e, now))
  const limit = new Date(now.getFullYear(), now.getMonth(), now.getDate() + SOON_DAYS)
  const soon = left.filter((e) => new Date(localDay(e.at) + 'T00:00').getTime() < limit.getTime())
  const due = subjects.filter((s) => s.due > 0)
  const next = (id: number, kind: CalEvent['kind']) => left.find((e) => e.subject_id === id && e.kind === kind)
  return (
    <div className="mx-auto flex max-w-[1440px] flex-col gap-6 p-6">
      <div>
        <h1 className="text-xl font-semibold">대시보드</h1>
        <p className="text-muted-foreground">{now.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' })}</p>
      </div>
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section>
          <h2 className="mb-3 text-xs text-muted-foreground">과목</h2>
          {!subjects.length && <p className="text-muted-foreground">과목이 없습니다. 과목 목록에서 만들거나 Canvas에서 가져오세요.</p>}
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4">
            {subjects.map((s) => {
              const exam = next(s.id, 'exam')
              const dl = next(s.id, 'assignment')
              return (
                <li key={s.id}>
                  <button className="flex h-full w-full flex-col overflow-hidden rounded-xl border bg-surface text-left transition-colors hover:bg-muted/60" onClick={() => onOpen(s.id)}>
                    <span aria-hidden className="h-1 w-full" style={{ background: subjectColor(ids, s.id) }} />
                    <span className="flex flex-1 flex-col gap-1 p-5">
                      <span className="truncate font-medium">{s.name}</span>
                      <span className="text-xs text-muted-foreground">
                        회차 <span className="font-mono">{s.lectures}</span> · 카드 <span className="font-mono">{s.cards}</span>
                        {s.canvas_course != null && ' · Canvas'}
                      </span>
                      <span className="mt-3 flex flex-col gap-1 text-xs">
                        <span className={s.due > 0 ? 'text-primary' : 'text-muted-foreground'}>
                          오늘 복습 <span className="font-mono">{s.due}</span>장
                        </span>
                        {exam && (
                          <span className="truncate">
                            {exam.title} <span className="font-mono text-muted-foreground">{dday(exam.at)}</span>
                          </span>
                        )}
                        {dl && (
                          <span className="truncate text-muted-foreground">
                            마감 <span className="font-mono">{mmdd(dl.at)}</span> {dl.title}
                          </span>
                        )}
                      </span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
        <aside>
          <h2 className="mb-3 text-xs text-muted-foreground">할 일</h2>
          {error && <p className="text-destructive">일정을 불러오지 못했습니다. {error}</p>}
          <ul>
            {due.map((s) => (
              <li key={`r${s.id}`} className="flex h-12 items-center gap-2 border-b">
                <Dot color={subjectColor(ids, s.id)} />
                <span className="min-w-0 flex-1 truncate">
                  {s.name} <span className="text-xs text-muted-foreground">복습 <span className="font-mono">{s.due}</span>장</span>
                </span>
                <Button size="sm" onClick={() => onReview(s.id)}>
                  복습
                </Button>
              </li>
            ))}
            {soon.map((e) => (
              <li key={`${e.kind}${e.id}`}>
                <button className="flex w-full items-center gap-2 border-b py-2 text-left hover:bg-muted/60" onClick={() => onOpen(e.subject_id, tabOf(e))}>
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
              </li>
            ))}
          </ul>
          {events && !due.length && !soon.length && <p className="text-muted-foreground">2주 안에 할 일이 없습니다.</p>}
          {news.length > 0 && (
            <>
              <h2 className="mt-8 mb-3 text-xs text-muted-foreground">최근 공지</h2>
              <ul>
                {news.map((a) => (
                  <li key={a.canvas_id}>
                    <button className="flex w-full items-start gap-2 border-b py-2 text-left hover:bg-muted/60" title={a.preview} onClick={() => onOpen(a.subject_id, 'canvas')}>
                      <span className="w-10 shrink-0 pt-0.5 font-mono text-xs text-muted-foreground">{a.at ? mmdd(a.at) : '–'}</span>
                      <span className="flex pt-1.5">
                        <Dot color={subjectColor(ids, a.subject_id)} />
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className={`truncate ${IMPORTANT.test(a.title + a.preview) ? 'font-semibold' : ''}`}>{a.title}</span>
                        <span className="truncate text-xs text-muted-foreground">{a.subject}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </aside>
      </div>
    </div>
  )
}
