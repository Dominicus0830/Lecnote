// 통합 사이드바: 대시보드·캘린더, 과목 묶음(과목 메뉴·삭제), 최근 대화, Canvas 연결. 새 과목 입력 줄과 과목 삭제 확인 창도 여기
import { useState } from 'react'
import { CalendarDays, ChevronDown, FileText, Film, Home, Layers, LayoutDashboard, ListChecks, MessageSquare, Paperclip, Plus, School, Target, Trash2, TrendingUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { del, errText, postJson, type Chat, type Subject } from '@/lib/api'
import { subjectColor } from '@/lib/calendar'
import { GROUPS, TAB_NAME, type Tab } from './Subject'

export type Sel = number | 'none'

/** 과목 삭제 확인. 회차(녹음·슬라이드 정리본)는 "과목 없음"으로 남고, 과목에 딸린 학습 기록은 함께 지워진다 (DB ON DELETE CASCADE) */
export function DeleteSubjectDialog({ subject, open, onClose, onDeleted }: { subject: Subject; open: boolean; onClose: () => void; onDeleted: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{subject.name} 과목을 삭제할까요?</DialogTitle>
          <DialogDescription>
            {subject.lectures > 0 ? (
              <>
                회차 <span className="font-mono">{subject.lectures}</span>개(녹음·슬라이드 정리)는 지워지지 않고 "과목 없음"으로 옮겨집니다.
              </>
            ) : (
              '이 과목에는 회차가 없습니다.'
            )}{' '}
            학습 대화, 암기 카드{subject.cards > 0 && <> <span className="font-mono">{subject.cards}</span>장</>}과 복습 기록, 퀴즈, 노트·학습 자료, 시험, Canvas에서 가져온 항목은 함께 지워지며 되돌릴 수 없습니다.
          </DialogDescription>
        </DialogHeader>
        {error && <p className="text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            취소
          </Button>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() => {
              setBusy(true)
              del(`/subjects/${subject.id}`).then(
                () => {
                  setBusy(false)
                  onDeleted()
                },
                (e) => {
                  setBusy(false)
                  setError(errText(e))
                },
              )
            }}
          >
            과목 삭제
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** 과목 이름 입력 한 줄. Enter = 만들기, Esc = 취소. 사이드바(안내 한 줄)와 빈 화면(버튼)이 같이 쓴다 */
export function SubjectNameForm({
  onCreated,
  onCancel,
  autoFocus,
  withButton,
}: {
  onCreated: (s: Subject) => void
  onCancel?: () => void
  autoFocus?: boolean
  withButton?: boolean
}) {
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    if (!name.trim()) return onCancel?.()
    try {
      const r = await postJson<{ id: number; name: string }>('/subjects', { name })
      setName('')
      onCreated({ ...r, lectures: 0, cards: 0, due: 0, new_per_day: null, reviews_per_day: null, canvas_course: null, canvas_synced: null, created_at: '' })
    } catch (e) {
      setError(errText(e))
    }
  }
  const input = (
    <Input
      autoFocus={autoFocus}
      value={name}
      aria-label="새 과목 이름"
      placeholder="과목 이름"
      onChange={(e) => {
        setName(e.target.value)
        setError(null)
      }}
      onKeyDown={(e) => {
        // 한글 조합 중 Enter는 글자 확정용이라 무시
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter') submit()
        else if (e.key === 'Escape') onCancel?.()
      }}
      onBlur={() => !withButton && !name.trim() && onCancel?.()}
    />
  )
  return (
    <div className="flex flex-col gap-1">
      {withButton ? (
        <div className="flex gap-2">
          {input}
          <Button onClick={submit}>과목 만들기</Button>
        </div>
      ) : (
        <>
          {input}
          <p className="text-xs text-muted-foreground">
            <kbd>Enter</kbd> 만들기 · <kbd>Esc</kbd> 취소
          </p>
        </>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  )
}

/** 사이드바에서 고를 수 있는 곳 */
export type Place = { page: 'dashboard' | 'calendar' | 'canvas' } | { subject: Sel; tab?: Tab } | { chat: number }

const TAB_ICON: Record<Tab, typeof Home> = {
  home: Home,
  sessions: Film,
  notes: FileText,
  materials: Paperclip,
  chats: MessageSquare,
  cards: Layers,
  quiz: ListChecks,
  exams: Target,
  progress: TrendingUp,
  canvas: School,
}
const CLOSED = 'lecnote.closedGroups'
const RECENT_CHATS = 3

type Props = {
  subjects: Subject[]
  unassigned: number
  /** 지금 보는 곳: 'dashboard' | 'calendar' | 'canvas' | `${과목 id 또는 none}:${탭}` | `chat:${id}` */
  active: string
  /** 지금 과목 (최근 대화·과목 묶음 자동 펼침) */
  sel: Sel | null
  /** 지금 과목의 대화 (최근 먼저) */
  chats: Chat[] | null
  onGo: (p: Place) => void
  onCreated: (s: Subject) => void
  onDeleted: () => void
}

/** 통합 사이드바 (Claude Desktop식): 대시보드·캘린더, 과목 묶음(과목 메뉴), 지금 과목의 최근 대화, Canvas 연결 */
export function Sidebar({ subjects, unassigned, active, sel, chats, onGo, onCreated, onDeleted }: Props) {
  const [adding, setAdding] = useState(false)
  const [deleting, setDeleting] = useState<Subject | null>(null)
  const [closed, setClosed] = useState<Set<string>>(() => new Set(JSON.parse(localStorage.getItem(CLOSED) ?? '[]')))
  const toggle = (k: string) =>
    setClosed((c) => {
      const n = new Set(c)
      if (n.has(k)) n.delete(k)
      else n.add(k)
      localStorage.setItem(CLOSED, JSON.stringify([...n]))
      return n
    })
  /** 과목 묶음: 기본은 지금 과목만 펼침. flip = 기본과 반대로 둔 과목 (앱을 다시 열면 기본으로) */
  const [flip, setFlip] = useState<Set<number>>(new Set())
  const flipOf = (id: number) =>
    setFlip((f) => {
      const n = new Set(f)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const ids = subjects.map((s) => s.id)
  const row = (on: boolean) =>
    `flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left transition-colors ${on ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'}`
  const end = 'ml-auto shrink-0 font-mono text-xs text-muted-foreground'
  const top = (key: 'dashboard' | 'calendar', label: string, Icon: typeof Home) => (
    <button className={row(active === key)} aria-current={active === key ? 'page' : undefined} onClick={() => onGo({ page: key })}>
      <Icon className="size-4" strokeWidth={1.75} />
      {label}
    </button>
  )
  const recent = (chats ?? []).slice(0, RECENT_CHATS)

  return (
    <nav aria-label="탐색" className="flex h-full w-[264px] flex-col bg-surface">
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-auto p-2">
        {top('dashboard', '대시보드', LayoutDashboard)}
        {top('calendar', '캘린더', CalendarDays)}

        <button className="mt-4 flex h-7 items-center gap-1 px-2 text-xs text-muted-foreground hover:text-foreground" aria-expanded={!closed.has('subjects')} onClick={() => toggle('subjects')}>
          과목
          <ChevronDown className={`size-3.5 transition-transform ${closed.has('subjects') ? '-rotate-90' : ''}`} strokeWidth={1.75} />
        </button>
        {!closed.has('subjects') && (
          <>
            {subjects.map((s) => {
              const open = (sel === s.id) !== flip.has(s.id)
              const tabs = GROUPS.flatMap((g) => g.tabs).filter((t) => t !== 'canvas' || s.canvas_course != null)
              return (
                <div key={s.id} className="group/s">
                  <div className="relative flex items-center">
                    <button
                      className={row(false) + ' pr-14'}
                      aria-expanded={open}
                      onClick={() => {
                        // 닫힌 묶음은 펼치고 과목 홈으로, 열린 묶음의 머리를 다시 누르면 접는다
                        if (open && sel === s.id) flipOf(s.id)
                        else {
                          // 다른 과목으로 가면 그 과목이 기본으로 펼쳐지므로 뒤집어 둔 표시는 지운다
                          if (flip.has(s.id)) flipOf(s.id)
                          onGo({ subject: s.id })
                        }
                      }}
                    >
                      <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: subjectColor(ids, s.id) }} />
                      <span className="min-w-0 flex-1 truncate text-foreground">{s.name}</span>
                    </button>
                    <button
                      aria-label={`${s.name} 과목 삭제`}
                      title="과목 삭제"
                      className="absolute right-8 flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 group-hover/s:opacity-100 hover:text-destructive focus-visible:opacity-100"
                      onClick={() => setDeleting(s)}
                    >
                      <Trash2 className="size-3.5" strokeWidth={1.75} />
                    </button>
                    <button aria-label={open ? `${s.name} 접기` : `${s.name} 펴기`} className="absolute right-1 flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted" onClick={() => flipOf(s.id)}>
                      <ChevronDown className={`size-3.5 transition-transform ${open ? '' : '-rotate-90'}`} strokeWidth={1.75} />
                    </button>
                  </div>
                  {open && (
                    <div className="mb-2 flex flex-col gap-0.5 pl-4">
                      {tabs.map((t) => {
                        const Icon = TAB_ICON[t]
                        const on = active === `${s.id}:${t}` || (t === 'chats' && sel === s.id && active.startsWith('chat:'))
                        return (
                          <button key={t} className={row(on)} aria-current={on ? 'page' : undefined} onClick={() => onGo({ subject: s.id, tab: t })}>
                            <Icon className="size-4" strokeWidth={1.75} />
                            {TAB_NAME[t]}
                            {t === 'sessions' && s.lectures > 0 && <span className={end}>{s.lectures}</span>}
                            {t === 'cards' && s.due > 0 && (
                              <span className={end} title="오늘 복습할 카드">
                                {s.due}
                              </span>
                            )}
                            {t === 'chats' && sel === s.id && !!chats?.length && <span className={end}>{chats.length}</span>}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}
            {unassigned > 0 && (
              <button className={row(active.startsWith('none:'))} onClick={() => onGo({ subject: 'none' })}>
                <span aria-hidden className="size-2 shrink-0 rounded-full border border-muted-foreground" />
                과목 없음
                <span className={end}>{unassigned}</span>
              </button>
            )}
            {adding ? (
              <div className="px-1 pt-1">
                <SubjectNameForm
                  autoFocus
                  onCancel={() => setAdding(false)}
                  onCreated={(s) => {
                    setAdding(false)
                    onCreated(s)
                  }}
                />
              </div>
            ) : (
              <button className={row(false)} onClick={() => setAdding(true)}>
                <Plus className="size-4" strokeWidth={1.75} />
                과목 추가
              </button>
            )}
          </>
        )}

        {typeof sel === 'number' && recent.length > 0 && (
          <>
            <button className="mt-4 flex h-7 items-center gap-1 px-2 text-xs text-muted-foreground hover:text-foreground" aria-expanded={!closed.has('recent')} onClick={() => toggle('recent')}>
              최근 대화
              <ChevronDown className={`size-3.5 transition-transform ${closed.has('recent') ? '-rotate-90' : ''}`} strokeWidth={1.75} />
            </button>
            {!closed.has('recent') && (
              <>
                {recent.map((c) => (
                  <button key={c.id} className={row(active === `chat:${c.id}`)} aria-current={active === `chat:${c.id}` ? 'page' : undefined} onClick={() => onGo({ chat: c.id })}>
                    <span className="min-w-0 flex-1 truncate">{c.title || '새 대화'}</span>
                    {c.busy && <span className="shrink-0 text-xs text-muted-foreground">답하는 중</span>}
                  </button>
                ))}
                {chats!.length > RECENT_CHATS && (
                  <button className={row(false) + ' text-xs'} onClick={() => onGo({ subject: sel, tab: 'chats' })}>
                    모두 보기 <span className="font-mono">{chats!.length}</span>
                  </button>
                )}
              </>
            )}
          </>
        )}
      </div>
      <div className="border-t p-2">
        <button className={row(active === 'canvas')} aria-current={active === 'canvas' ? 'page' : undefined} onClick={() => onGo({ page: 'canvas' })}>
          <School className="size-4" strokeWidth={1.75} />
          Canvas 연결
        </button>
      </div>
      {deleting && (
        <DeleteSubjectDialog
          key={deleting.id}
          subject={deleting}
          open
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            setDeleting(null)
            onDeleted()
          }}
        />
      )}
    </nav>
  )
}
