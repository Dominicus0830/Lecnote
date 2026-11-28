// 과목 화면: 머리글(이름 바꾸기, 삭제) + 탭(홈: 복습·최근 회차·학습 대화 / 회차: 전체 표, 검색, 정렬 / 카드: 암기 카드 / 퀴즈 / 노트 / 시험 대비 / 진도). 메뉴는 Canvas처럼 왼쪽 세로
import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Menu, Pencil, Plus, Trash2 } from 'lucide-react'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { del, errText, isTauri, patchJson, type Chat, type Lecture, type Subject as SubjectT } from '@/lib/api'
import { day, hms } from '@/lib/format'
import { AddLecture } from './AddLecture'
import { Cards } from './Cards'
import { CanvasTab } from './CanvasTab'
import { Exams } from './Exams'
import { Notes } from './Notes'
import { Progress as ProgressTab } from './Progress'
import { Quizzes, type QuizSource } from './Quizzes'
import { ChatsTab, SubjectHome } from './SubjectHome'

type SortKey = 'no' | 'title' | 'duration' | 'date'

function Status({ l }: { l: Lecture }) {
  if (l.status === 'error') return <span className="text-destructive">실패</span>
  if (l.status === 'processing' || l.status === 'new') return <span className="text-foreground">처리 중</span>
  return <span className="text-muted-foreground">처리 완료</span>
}

/** "30/42" + 48px 막대. 슬라이드가 없으면(음성 전용) 표시 없음 */
function Progress({ done, total }: { done: number; total: number }) {
  if (total === 0) return <span className="text-muted-foreground">–</span>
  return (
    <span className="inline-flex items-center justify-end gap-2">
      <span className="font-mono text-xs text-muted-foreground">
        {done}/{total}
      </span>
      <span className="h-1 w-12 overflow-hidden rounded-sm bg-border" aria-hidden>
        <span className="block h-1 w-full origin-left bg-muted-foreground" style={{ transform: `scaleX(${done / total})` }} />
      </span>
    </span>
  )
}

/** 정렬 가능한 머리글: 클릭하면 같은 열은 방향만 바뀐다 */
function SortHead({ k, sort, onSort, className, children }: { k: SortKey; sort: [SortKey, 1 | -1]; onSort: (k: SortKey) => void; className?: string; children: string }) {
  const on = sort[0] === k
  const Arrow = sort[1] === 1 ? ArrowUp : ArrowDown
  return (
    <TableHead className={className} aria-sort={on ? (sort[1] === 1 ? 'ascending' : 'descending') : 'none'}>
      <button className={`inline-flex items-center gap-1 ${on ? 'text-foreground' : ''}`} onClick={() => onSort(k)}>
        {children}
        {on && <Arrow className="size-3" strokeWidth={1.75} />}
      </button>
    </TableHead>
  )
}

/** 머리글 아이콘 버튼 + 이름 툴팁 */
function IconAction({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClick}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

type Props = {
  /** null = 과목 없는 회차 묶음 */
  subject: SubjectT | null
  lectures: Lecture[]
  onOpen: (l: Lecture, job: number) => void
  /** 과목 이름/삭제/회차 추가 뒤 목록 다시 읽기 */
  onChanged: () => void
  /** null = 아직 불러오는 중 */
  chats: Chat[] | null
  onOpenChat: (id: number) => void
  onNewChat: () => void
  /** 탭은 App이 과목별로 기억한다 (회차를 열었다 돌아와도 그대로) */
  tab: Tab
  onTab: (t: Tab) => void
  onReview: () => void
  /** 시험 범위 카드 몰아 복습 */
  onExamReview: (e: { id: number; title: string }) => void
  onQuiz: (s: QuizSource) => void
  onNote: (id: number) => void
}

export type Tab = 'home' | 'sessions' | 'notes' | 'chats' | 'cards' | 'quiz' | 'exams' | 'progress' | 'canvas'
/** 과목 메뉴 묶음 (Canvas는 연결된 과목만) */
const GROUPS: { label: string; tabs: Tab[] }[] = [
  { label: '공부', tabs: ['home', 'sessions', 'notes', 'chats'] },
  { label: '연습', tabs: ['cards', 'quiz', 'exams'] },
  { label: '기록', tabs: ['progress'] },
  { label: '연결', tabs: ['canvas'] },
]
const NAV = 'lecnote.subjectNav'
const TAB_NAME: Record<Tab, string> = { home: '홈', sessions: '회차', cards: '카드', quiz: '퀴즈', notes: '노트', exams: '시험 대비', progress: '진도', canvas: 'Canvas', chats: '학습 대화' }

export function Subject({ subject, lectures, onOpen, onChanged, chats, onOpenChat, onNewChat, tab: tab0, onTab: setTab, onReview, onExamReview, onQuiz, onNote }: Props) {
  // 과목 없는 묶음엔 홈(대화)이 없다
  // Canvas 메뉴는 Canvas 과목과 연결된 과목에만
  const groups = GROUPS.map((g) => ({ ...g, tabs: g.tabs.filter((t) => t !== 'canvas' || subject?.canvas_course != null) })).filter((g) => g.tabs.length)
  const TABS: Tab[] = groups.flatMap((g) => g.tabs)
  const tab: Tab = subject ? (TABS.includes(tab0) ? tab0 : 'home') : 'sessions'
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<[SortKey, 1 | -1]>(['no', -1])
  const [adding, setAdding] = useState(false)
  const [dropped, setDropped] = useState<string[]>()
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const search = useRef<HTMLInputElement>(null)
  /** 과목 메뉴 펼침 (앱 전체에서 기억) */
  const [navOpen, setNavOpen] = useState(() => localStorage.getItem(NAV) !== 'closed')
  const toggleNav = () =>
    setNavOpen((o) => {
      localStorage.setItem(NAV, o ? 'closed' : 'open')
      return !o
    })

  // 과목 화면에 파일을 놓으면 이 과목 회차 추가 창을 연다
  useEffect(() => {
    if (!isTauri || adding || !subject) return
    let un = () => {}
    getCurrentWebview()
      .onDragDropEvent((e) => {
        if (e.payload.type === 'drop') {
          setDropped(e.payload.paths)
          setAdding(true)
        }
      })
      .then((u) => (un = u))
    return () => un()
  }, [adding, subject])

  // "/" 검색, Ctrl+N 회차 추가 (P5)
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        setTab('sessions')
        e.preventDefault()
        // 회차 탭으로 바꾼 뒤 그려진 검색칸에 포커스
        setTimeout(() => search.current?.focus())
      } else if (e.ctrlKey && e.key.toLowerCase() === 'n' && subject && !document.querySelector('[role=dialog]')) {
        e.preventDefault()
        setAdding(true)
      }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [subject, setTab])

  const rename = async () => {
    if (!subject || !name.trim() || name.trim() === subject.name) return setRenaming(false)
    try {
      await patchJson(`/subjects/${subject.id}`, { name })
      setRenaming(false)
      setError(null)
      onChanged()
    } catch (e) {
      setError(errText(e))
    }
  }

  const rows = lectures
    .filter((l) => q === '' || l.title.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => {
      const [k, dir] = sort
      const v = k === 'title' ? a.title.localeCompare(b.title, 'ko') : k === 'duration' ? (a.duration_s ?? 0) - (b.duration_s ?? 0) : k === 'date' ? a.created_at.localeCompare(b.created_at) : (a.no ?? 0) - (b.no ?? 0) || a.id - b.id
      return v * dir
    })
  const onSort = (k: SortKey) => setSort(([k0, d]) => (k0 === k ? [k, d === 1 ? -1 : 1] : [k, k === 'title' ? 1 : -1]))

  return (
    <div className="flex min-h-full">
      {/* 과목 메뉴: Canvas 과목 탐색처럼 세로로. ☰로 접는다 */}
      {subject && navOpen && (
        <nav
          role="tablist"
          aria-label="과목 메뉴"
          aria-orientation="vertical"
          className="flex w-40 shrink-0 flex-col gap-1 border-r px-3 py-6"
          onKeyDown={(e) => {
            // 위아래 화살표로 메뉴 이동 (WAI-ARIA 탭 패턴, 세로)
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
            e.preventDefault()
            const next = TABS[(TABS.indexOf(tab) + (e.key === 'ArrowDown' ? 1 : TABS.length - 1)) % TABS.length]
            setTab(next)
            setTimeout(() => document.getElementById(`tab-${next}`)?.focus())
          }}
        >
          {groups.map((g, gi) => (
            <div key={g.label} className={`flex flex-col gap-1 ${gi ? 'mt-4' : ''}`}>
              {/* 묶음 이름: 탭이 아니므로 화면 읽기에서는 건너뛴다 */}
              <span aria-hidden className="px-2 pb-1 text-xs text-muted-foreground">
                {g.label}
              </span>
              {g.tabs.map((t) => (
                <button
                  key={t}
                  id={`tab-${t}`}
                  role="tab"
                  aria-selected={tab === t}
                  aria-controls={`panel-${t}`}
                  tabIndex={tab === t ? 0 : -1}
                  className={`flex h-8 items-center rounded-md border-l-2 px-2 text-left transition-colors ${tab === t ? 'border-primary bg-muted text-foreground' : 'border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground'}`}
                  onClick={() => setTab(t)}
                >
                  {TAB_NAME[t]}
                </button>
              ))}
            </div>
          ))}
        </nav>
      )}
      <div className="flex max-w-5xl min-w-0 flex-1 flex-col gap-4 p-6">
      <div className="flex items-center gap-1">
        {subject && (
          <IconAction label={navOpen ? '과목 메뉴 접기' : '과목 메뉴 펴기'} onClick={toggleNav}>
            <Menu strokeWidth={1.75} />
          </IconAction>
        )}
        {renaming && subject ? (
          <Input
            autoFocus
            aria-label="과목 이름"
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              setError(null)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') rename()
              else if (e.key === 'Escape') setRenaming(false)
            }}
            onBlur={rename}
            className="h-9 w-72 text-xl font-semibold"
          />
        ) : (
          <h1 className="truncate text-xl font-semibold">{subject?.name ?? '과목 없음'}</h1>
        )}
        {subject && !renaming && (
          <>
            <IconAction
              label="이름 바꾸기"
              onClick={() => {
                setName(subject.name)
                setRenaming(true)
              }}
            >
              <Pencil strokeWidth={1.75} />
            </IconAction>
            <IconAction label="과목 삭제" onClick={() => setDeleting(true)}>
              <Trash2 strokeWidth={1.75} />
            </IconAction>
          </>
        )}
        {subject && tab === 'sessions' && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button className="ml-auto" onClick={() => setAdding(true)}>
                <Plus strokeWidth={1.75} />
                회차 추가
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <kbd className="border-background/30 text-background">Ctrl</kbd> <kbd className="border-background/30 text-background">N</kbd>
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
      {!subject && <p className="text-muted-foreground">과목이 정해지지 않은 회차입니다.</p>}

      {subject && tab === 'home' && (
        <div role="tabpanel" id="panel-home" aria-labelledby="tab-home">
          <SubjectHome
            subject={subject}
            onReview={onReview}
            onExams={() => setTab('exams')}
            onCanvas={() => setTab('canvas')}
            onProgress={() => setTab('progress')}
            onQuiz={onQuiz}
            lectures={lectures}
            onOpenLecture={(l) => l.last_job != null && onOpen(l, l.last_job)}
            onAddLecture={() => setAdding(true)}
            onAllLectures={() => setTab('sessions')}
          />
        </div>
      )}

      {subject && tab === 'cards' && (
        <div role="tabpanel" id="panel-cards" aria-labelledby="tab-cards">
          <Cards subjectId={subject.id} limits={[subject.new_per_day, subject.reviews_per_day]} due={subject.due} onReview={onReview} onChanged={onChanged} />
        </div>
      )}

      {subject && tab === 'quiz' && (
        <div role="tabpanel" id="panel-quiz" aria-labelledby="tab-quiz">
          <Quizzes subjectId={subject.id} onRun={onQuiz} />
        </div>
      )}

      {subject && tab === 'notes' && (
        <div role="tabpanel" id="panel-notes" aria-labelledby="tab-notes">
          <Notes subjectId={subject.id} onOpen={onNote} />
        </div>
      )}

      {subject && tab === 'chats' && (
        <div role="tabpanel" id="panel-chats" aria-labelledby="tab-chats">
          <ChatsTab chats={chats} lectures={lectures} onOpenChat={onOpenChat} onNewChat={onNewChat} />
        </div>
      )}

      {subject && tab === 'exams' && (
        <div role="tabpanel" id="panel-exams" aria-labelledby="tab-exams">
          <Exams subjectId={subject.id} lectures={lectures} onReview={onExamReview} onQuiz={onQuiz} onNote={onNote} />
        </div>
      )}

      {subject && tab === 'canvas' && (
        <div role="tabpanel" id="panel-canvas" aria-labelledby="tab-canvas">
          <CanvasTab subject={subject} onChanged={onChanged} onOpenChat={onOpenChat} />
        </div>
      )}

      {subject && tab === 'progress' && (
        <div role="tabpanel" id="panel-progress" aria-labelledby="tab-progress">
          <ProgressTab subjectId={subject.id} onReview={onReview} onQuiz={onQuiz} />
        </div>
      )}

      {tab === 'sessions' && (
        <div role="tabpanel" id="panel-sessions" aria-labelledby={subject ? 'tab-sessions' : undefined} className="flex flex-col gap-4">
          {lectures.length > 0 && (
            <Input ref={search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="제목 검색 (/)" className="w-64" />
          )}
          {subject && lectures.length === 0 && (
            <p className="text-muted-foreground">회차가 없습니다. 강의 영상이나 녹음 파일을 끌어다 놓으세요.</p>
          )}
          {lectures.length > 0 && rows.length === 0 && <p className="text-muted-foreground">검색 결과가 없습니다.</p>}

          {rows.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <SortHead k="no" sort={sort} onSort={onSort} className="w-16">
                    회차
                  </SortHead>
                  <SortHead k="title" sort={sort} onSort={onSort}>
                    제목
                  </SortHead>
                  <TableHead className="w-14">형식</TableHead>
                  <SortHead k="duration" sort={sort} onSort={onSort} className="w-20 text-right">
                    길이
                  </SortHead>
                  <TableHead className="w-20">상태</TableHead>
                  <TableHead className="w-28 text-right">교정</TableHead>
                  <SortHead k="date" sort={sort} onSort={onSort} className="w-24 text-right">
                    추가한 날
                  </SortHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((l) => {
                  const job = l.last_job
                  // 처리 기록이 없는 행은 열 화면이 없으므로 누를 수 없게 (포커스·호버 없음)
                  const open = job != null ? () => onOpen(l, job) : undefined
                  return (
                    <TableRow
                      key={l.id}
                      tabIndex={open ? 0 : undefined}
                      className={`h-8 cursor-default ${open ? '' : 'hover:bg-transparent'}`}
                      onClick={open}
                      onKeyDown={(e) => open && e.key === 'Enter' && open()}
                    >
                      <TableCell className="font-mono text-xs text-muted-foreground">{l.no != null ? String(l.no).padStart(2, '0') : '–'}</TableCell>
                      <TableCell className="max-w-0 truncate font-medium">{l.title}</TableCell>
                      <TableCell className="text-muted-foreground">{l.kind === 'video' ? '영상' : '음성'}</TableCell>
                      <TableCell className="text-right font-mono text-xs text-muted-foreground">{hms(l.duration_s)}</TableCell>
                      <TableCell>
                        <Status l={l} />
                      </TableCell>
                      <TableCell className="text-right">
                        <Progress done={l.corrected} total={l.slides} />
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs text-muted-foreground">{day(l.created_at)}</TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </div>
      )}

      {subject && (
        <>
          <AddLecture
            open={adding}
            subject={subject.name}
            initial={dropped}
            onClose={() => {
              setAdding(false)
              setDropped(undefined)
            }}
            onStarted={(l, job) => {
              setAdding(false)
              onChanged()
              onOpen(l, job)
            }}
          />
          <Dialog open={deleting} onOpenChange={setDeleting}>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>{subject.name} 과목을 삭제할까요?</DialogTitle>
                <DialogDescription>
                  {lectures.length > 0 ? (
                    <>
                      회차 <span className="font-mono">{lectures.length}</span>개와 노트는 지워지지 않고 "과목 없음"으로 옮겨집니다.
                    </>
                  ) : (
                    '이 과목에는 회차가 없습니다.'
                  )}
                  {!!chats?.length && (
                    <>
                      {' '}
                      학습 대화 <span className="font-mono">{chats?.length}</span>개는 함께 지워집니다.
                    </>
                  )}
                  {subject.cards > 0 && (
                    <>
                      {' '}
                      암기 카드 <span className="font-mono">{subject.cards}</span>장과 복습 기록도 함께 지워집니다.
                    </>
                  )}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="outline" onClick={() => setDeleting(false)}>
                  취소
                </Button>
                <Button
                  variant="destructive"
                  onClick={() =>
                    del(`/subjects/${subject.id}`).then(
                      () => {
                        setDeleting(false)
                        onChanged()
                      },
                      (e) => {
                        setDeleting(false)
                        setError(errText(e))
                      },
                    )
                  }
                >
                  과목 삭제
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      )}
      </div>
    </div>
  )
}
