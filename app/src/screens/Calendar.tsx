// 캘린더: 월 보기(일요일부터 6주). 전 과목 시험·Canvas 과제 마감·Canvas 일정을 과목 색으로. 누르면 그 과목의 시험/Canvas 메뉴로
import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { Subject } from '@/lib/api'
import { byDay, localTime, monthGrid, subjectColor, ymd } from '@/lib/calendar'
import { Dot, KIND, tabOf, useCalendar } from './Dashboard'
import type { Tab } from './Subject'

const WEEK = ['일', '월', '화', '수', '목', '금', '토']
const MAX = 3

export function Calendar({ subjects, onOpen }: { subjects: Subject[]; onOpen: (subject: number, tab?: Tab) => void }) {
  const { events, error } = useCalendar()
  const today = new Date()
  const [ym, setYm] = useState<[number, number]>([today.getFullYear(), today.getMonth()])
  const [y, m] = ym
  const move = (d: number) => setYm(([yy, mm]) => [new Date(yy, mm + d).getFullYear(), new Date(yy, mm + d).getMonth()])
  const days = byDay(events ?? [])
  const ids = subjects.map((s) => s.id)
  const todayKey = ymd(today)
  // 일정이 있는 과목만 범례에
  const shown = subjects.filter((s) => events?.some((e) => e.subject_id === s.id))
  return (
    <div className="mx-auto flex max-w-[1440px] flex-col gap-4 p-6">
      <div className="flex items-center gap-2">
        <h1 className="mr-2 text-xl font-semibold">
          <span className="font-mono">{y}</span>년 <span className="font-mono">{m + 1}</span>월
        </h1>
        <Button variant="outline" size="icon-sm" aria-label="이전 달" onClick={() => move(-1)}>
          <ChevronLeft strokeWidth={1.75} />
        </Button>
        <Button variant="outline" size="sm" onClick={() => setYm([today.getFullYear(), today.getMonth()])}>
          오늘
        </Button>
        <Button variant="outline" size="icon-sm" aria-label="다음 달" onClick={() => move(1)}>
          <ChevronRight strokeWidth={1.75} />
        </Button>
        <ul className="ml-auto flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {shown.map((s) => (
            <li key={s.id} className="flex items-center gap-2">
              <Dot color={subjectColor(ids, s.id)} />
              {s.name}
            </li>
          ))}
        </ul>
      </div>
      {error && <p className="text-destructive">일정을 불러오지 못했습니다. {error}</p>}
      {events?.length === 0 && <p className="text-muted-foreground">일정이 없습니다. 시험을 등록하거나 Canvas 과목을 동기화하세요.</p>}
      <div className="grid grid-cols-7 overflow-hidden rounded-xl border">
        {WEEK.map((w) => (
          <div key={w} className="border-b bg-surface py-2 text-center text-xs text-muted-foreground">
            {w}
          </div>
        ))}
        {monthGrid(y, m).map((d, i) => {
          const k = ymd(d)
          const list = days.get(k) ?? []
          const out = d.getMonth() !== m
          return (
            <div key={k} className={`flex min-h-28 min-w-0 flex-col gap-1 p-2 ${i % 7 ? 'border-l' : ''} ${i < 35 ? 'border-b' : ''} ${out ? 'bg-surface/60' : ''}`}>
              <span
                className={`flex size-6 items-center justify-center self-start rounded-full font-mono text-xs ${k === todayKey ? 'bg-primary text-primary-foreground' : out ? 'text-muted-foreground/60' : 'text-muted-foreground'}`}
              >
                {d.getDate()}
              </span>
              {list.slice(0, MAX).map((e) => (
                <button
                  key={`${e.kind}${e.id}`}
                  title={`${KIND[e.kind]} · ${e.subject} · ${e.title}${localTime(e.at) ? ` · ${localTime(e.at)}` : ''}`}
                  className="flex min-w-0 items-center gap-1 rounded-sm px-1 text-left text-xs hover:bg-muted"
                  onClick={() => onOpen(e.subject_id, tabOf(e))}
                >
                  <Dot color={subjectColor(ids, e.subject_id)} />
                  {localTime(e.at) && <span className="shrink-0 font-mono text-muted-foreground">{localTime(e.at)}</span>}
                  <span className={`truncate ${e.kind === 'exam' ? 'font-medium' : ''}`}>{e.title}</span>
                </button>
              ))}
              {list.length > MAX && (
                <span className="px-1 text-xs text-muted-foreground" title={list.slice(MAX).map((e) => e.title).join('\n')}>
                  +<span className="font-mono">{list.length - MAX}</span>개
                </span>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
