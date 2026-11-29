// 앱 셸(Claude Desktop식): 위쪽 줄(사이드바·뒤로/앞으로·현재 위치·오른쪽 패널) + 사이드바 | 본문 | 오른쪽 패널 | 옆 창 N열. 창 폭에 따라 lib/layout이 펼칠지 겹칠지 정한다
import { Fragment, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, PanelLeft, PanelRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { errText, getJson, type Chat as ChatT, type Lecture, type Subject as SubjectT } from '@/lib/api'
import { arrange } from '@/lib/layout'
import { Chat } from '@/screens/Chat'
import { Processing } from '@/screens/Processing'
import { Reader } from '@/screens/Reader'
import { Calendar } from '@/screens/Calendar'
import { CanvasSettings } from '@/screens/CanvasSettings'
import { Dashboard } from '@/screens/Dashboard'
import { NoteView } from '@/screens/Notes'
import { Panes, type PaneEntry } from '@/screens/Panes'
import { QuizRun } from '@/screens/QuizRun'
import type { QuizSource } from '@/screens/Quizzes'
import { Review } from '@/screens/Review'
import { RightPanel, type PaneTarget, type PanelMode } from '@/screens/RightPanel'
import { Sidebar, SubjectNameForm, type Place, type Sel } from '@/screens/Sidebar'
import { Subject, TAB_NAME, type Tab } from '@/screens/Subject'
import { NewChatDialog } from '@/screens/SubjectHome'

/** 회차를 열면: 처리가 끝났으면 리더, 아니면 처리 중 화면 */
type Job = { lecture: Lecture; job: number; read: boolean }
const LAST = 'lecnote.subject'
const PAGE = 'lecnote.page'
const SIDE = 'lecnote.side'
const INFO = 'lecnote.info'
/** 과목 밖 화면. subject = 과목 화면 */
type Page = 'dashboard' | 'subject' | 'calendar' | 'canvas'
type Pane = PaneEntry & { target: PaneTarget; subjectName: string }

const kbd = (k: string) => <kbd className="ml-2 rounded border px-1 font-mono text-[11px]">{k}</kbd>

export default function App() {
  const [subjects, setSubjects] = useState<SubjectT[] | null>(null)
  const [lectures, setLectures] = useState<Lecture[]>([])
  const [error, setError] = useState<string | null>(null)
  const [sel, setSel] = useState<Sel | null>(() => {
    const v = localStorage.getItem(LAST)
    return v === 'none' ? 'none' : v ? Number(v) : null
  })
  const [job, setJob] = useState<Job | null>(null)
  const [chat, setChat] = useState<number | null>(null)
  /** 어느 과목의 대화 목록인지 함께 (과목을 바꾸면 새로 읽을 때까지 null) */
  const [chatList, setChatList] = useState<{ subject: number; list: ChatT[] } | null>(null)
  /** 과목별 마지막 탭 (회차를 열었다 돌아와도 유지) */
  const [tabs, setTabs] = useState<Record<number, Tab>>({})
  const [newChat, setNewChat] = useState(false)
  /** 복습 화면: true = 오늘 복습, {id, title} = 시험 범위 몰아 복습 */
  const [review, setReview] = useState<boolean | { id: number; title: string }>(false)
  const [quiz, setQuiz] = useState<QuizSource | null>(null)
  const [note, setNote] = useState<number | null>(null)
  const [page, setPage0] = useState<Page>(() => (localStorage.getItem(PAGE) as Page | null) ?? 'dashboard')
  const setPage = (p: Page) => {
    localStorage.setItem(PAGE, p)
    setPage0(p)
  }
  /** 사이드바·오른쪽 패널을 펴 두고 싶은지 (기억). 창이 좁으면 겹쳐 여는 임시 열림(temp)으로 바뀐다 */
  const [wantSide, setWantSide] = useState(() => localStorage.getItem(SIDE) !== 'closed')
  const [wantInfo, setWantInfo] = useState(() => localStorage.getItem(INFO) !== 'closed')
  const [sideTemp, setSideTemp] = useState(false)
  const [infoTemp, setInfoTemp] = useState(false)
  const [width, setWidth] = useState(window.innerWidth)
  const [panes, setPanes] = useState<Pane[]>([])
  const clock = useRef(0)

  const load = () =>
    Promise.all([getJson<SubjectT[]>('/subjects'), getJson<Lecture[]>('/lectures')]).then(
      ([s, l]) => {
        setSubjects(s)
        setLectures(l)
        setError(null)
      },
      (e) => setError(errText(e)),
    )
  useEffect(() => {
    load()
    // 창을 다시 보면 갱신: 자정이 지났거나 10분 대기 카드가 시각이 됐을 수 있다 (오늘 복습 수)
    const f = () => load()
    const r = () => setWidth(window.innerWidth)
    window.addEventListener('focus', f)
    window.addEventListener('resize', r)
    return () => {
      window.removeEventListener('focus', f)
      window.removeEventListener('resize', r)
    }
  }, [])

  // 처리 중인 회차가 있으면 3초마다 목록 갱신 (로컬 호출이라 부담 없음)
  const busy = lectures.some((l) => l.status === 'processing' || l.status === 'new')
  useEffect(() => {
    if (!busy) return
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [busy])

  const closeFull = () => {
    setJob(null)
    setChat(null)
    setReview(false)
    setQuiz(null)
    setNote(null)
  }
  const select = (s: Sel) => {
    setPage('subject')
    setSel(s)
    closeFull()
    localStorage.setItem(LAST, String(s))
  }

  const unassigned = lectures.filter((l) => l.subject_id == null).length
  // 고른 과목이 지워졌거나 처음 열면 첫 과목
  const cur: Sel | null =
    sel === 'none' ? (unassigned ? 'none' : (subjects?.[0]?.id ?? null)) : subjects?.some((s) => s.id === sel) ? sel : (subjects?.[0]?.id ?? (unassigned ? 'none' : null))
  const subject = typeof cur === 'number' ? (subjects?.find((s) => s.id === cur) ?? null) : null
  const subjectId = subject?.id
  const chats = chatList && chatList.subject === subjectId ? chatList.list : null
  const loadChats = () => {
    if (subjectId == null) return
    getJson<ChatT[]>(`/chats?subject=${subjectId}`).then((list) => setChatList({ subject: subjectId, list }), (e) => setError(errText(e)))
  }
  useEffect(loadChats, [subjectId]) // eslint-disable-line react-hooks/exhaustive-deps
  // 답하는 중인 대화가 있으면 목록(실행 점)을 3초마다 갱신
  const chatBusy = chats?.some((c) => c.busy)
  useEffect(() => {
    if (!chatBusy) return
    const t = setInterval(loadChats, 3000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatBusy])

  const tab: Tab = (subjectId != null && tabs[subjectId]) || 'home'
  const full = !!job || chat != null || !!review || !!quiz || note != null
  const onSubjectPage = page === 'subject' || full

  /* 뒤로/앞으로: 화면 상태를 스냅숏으로 쌓는다 (라우터 없이) */
  const snap = JSON.stringify({ page: full ? 'subject' : page, cur, tab, job: job && { l: job.lecture.id, j: job.job, r: job.read }, chat, review, quiz, note })
  const hist = useRef<{ list: string[]; pos: number; restoring: string | null }>({ list: [], pos: -1, restoring: null })
  const [, rerender] = useState(0)
  useEffect(() => {
    const h = hist.current
    if (h.restoring === snap) return void (h.restoring = null)
    if (h.list[h.pos] === snap) return
    h.list = [...h.list.slice(0, h.pos + 1), snap].slice(-100)
    h.pos = h.list.length - 1
    rerender((n) => n + 1)
  }, [snap])
  const restore = (s: string) => {
    const v = JSON.parse(s)
    hist.current.restoring = s
    setPage(v.page)
    if (v.cur != null) setSel(v.cur)
    if (typeof v.cur === 'number') setTabs((m) => ({ ...m, [v.cur]: v.tab }))
    const l = v.job && lectures.find((x) => x.id === v.job.l)
    setJob(l ? { lecture: l, job: v.job.j, read: v.job.r } : null)
    setChat(v.chat)
    setReview(v.review)
    setQuiz(v.quiz)
    setNote(v.note)
    rerender((n) => n + 1)
  }
  const step = (d: -1 | 1) => {
    const h = hist.current
    const to = h.pos + d
    if (to < 0 || to >= h.list.length) return
    h.pos = to
    restore(h.list[to])
  }

  const closeTemps = () => {
    setSideTemp(false)
    setInfoTemp(false)
  }
  const openSubject = (id: Sel, t?: Tab) => {
    select(id)
    if (t && typeof id === 'number') setTabs((m) => ({ ...m, [id]: t }))
    closeTemps()
  }
  const goPlace = (p: Place) => {
    closeTemps()
    if ('page' in p) {
      closeFull()
      setPage(p.page)
    } else if ('chat' in p) {
      setJob(null)
      setReview(false)
      setQuiz(null)
      setNote(null)
      setChat(p.chat)
    } else openSubject(p.subject, p.tab)
  }
  const openLecture = (l: Lecture) => {
    if (l.last_job == null) return
    if (l.subject_id != null && l.subject_id !== subjectId) select(l.subject_id)
    closeTemps()
    setJob({ lecture: l, job: l.last_job, read: l.status === 'ready' })
  }

  /* 옆 창 */
  const openBeside = (t: PaneTarget) => {
    const key = `${t.kind}:${t.id}`
    clock.current++
    setPanes((ps) => (ps.some((p) => p.key === key) ? ps.map((p) => (p.key === key ? { ...p, t: clock.current } : p)) : [...ps, { key, stack: false, t: clock.current, title: t.title, target: t, subjectName: subject?.name ?? '' }]))
  }
  const closePane = (key: string) => setPanes((ps) => ps.filter((p) => p.key !== key))

  const created = (s: SubjectT) => {
    load()
    select(s.id)
  }

  /* 오른쪽 패널이 보여 줄 것 */
  const mode: PanelMode =
    !full && page !== 'subject'
      ? { kind: 'overview' }
      : chat != null && subject
        ? { kind: 'chat', subject, chat }
        : job?.read
          ? { kind: 'reader', subject, lecture: job.lecture }
          : subject
            ? { kind: 'subject', subject }
            : { kind: 'none' }
  const arr = arrange(width, wantSide, wantInfo && mode.kind !== 'none', panes)
  const sideOpen = arr.side || sideTemp
  const infoOpen = mode.kind !== 'none' && (arr.info || infoTemp)
  const toggleSide = () => {
    if (arr.side || !wantSide) {
      localStorage.setItem(SIDE, wantSide ? 'closed' : 'open')
      setWantSide(!wantSide)
      setSideTemp(false)
    } else setSideTemp(!sideTemp)
  }
  const toggleInfo = () => {
    if (arr.info || !wantInfo) {
      localStorage.setItem(INFO, wantInfo ? 'closed' : 'open')
      setWantInfo(!wantInfo)
      setInfoTemp(false)
    } else setInfoTemp(!infoTemp)
  }

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.code === 'KeyB') {
        e.preventDefault()
        toggleSide()
      } else if (e.ctrlKey && e.code === 'Period') {
        e.preventDefault()
        toggleInfo()
      } else if (e.altKey && (e.code === 'ArrowLeft' || e.code === 'ArrowRight')) {
        e.preventDefault()
        step(e.code === 'ArrowLeft' ? -1 : 1)
      }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })

  if (error && !subjects)
    return (
      <div className="flex h-dvh items-center justify-center gap-3">
        <p className="text-destructive">daemon에 연결하지 못했습니다. {error}</p>
        <Button variant="outline" size="sm" onClick={load}>
          다시 연결
        </Button>
      </div>
    )
  if (!subjects) return <p className="p-6 text-muted-foreground">불러오는 중입니다.</p>

  /* 사이드바에서 켜 둘 줄, 위쪽 줄의 현재 위치 */
  const fullTab: Tab | null = chat != null ? 'chats' : job ? 'sessions' : review ? 'cards' : quiz ? 'quiz' : note != null ? 'notes' : null
  const active = !onSubjectPage ? page : chat != null ? `chat:${chat}` : `${cur}:${fullTab ?? tab}`
  const subjName = subject?.name ?? '과목 없음'
  const crumbs: { label: string; go?: () => void }[] = !onSubjectPage
    ? [{ label: page === 'dashboard' ? '대시보드' : page === 'calendar' ? '캘린더' : 'Canvas 연결' }]
    : [
        { label: subjName, go: full && cur != null ? () => openSubject(cur, 'home') : undefined },
        { label: TAB_NAME[fullTab ?? tab], go: full && cur != null ? () => openSubject(cur, fullTab ?? tab) : undefined },
        ...(chat != null ? [{ label: chats?.find((c) => c.id === chat)?.title || '새 대화' }] : []),
        ...(job ? [{ label: job.lecture.title }] : []),
        ...(typeof review === 'object' ? [{ label: `${review.title} 몰아 복습` }] : review ? [{ label: '오늘 복습' }] : []),
      ]
  const h = hist.current
  const ib = 'flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent'
  const tip = (label: string, key: string, node: React.ReactElement) => (
    <Tooltip>
      <TooltipTrigger asChild>{node}</TooltipTrigger>
      <TooltipContent>
        {label}
        {kbd(key)}
      </TooltipContent>
    </Tooltip>
  )

  return (
    <div className="grid h-dvh grid-rows-[44px_minmax(0,1fr)]">
      <header className="flex min-w-0 items-center gap-1 border-b bg-surface px-2">
        {tip(
          '사이드바',
          'Ctrl B',
          <button className={ib} aria-label="사이드바 접기·펴기" aria-pressed={sideOpen} onClick={toggleSide}>
            <PanelLeft className="size-4" strokeWidth={1.75} />
          </button>,
        )}
        {tip(
          '뒤로',
          'Alt ←',
          <button className={ib} aria-label="뒤로" disabled={h.pos <= 0} onClick={() => step(-1)}>
            <ChevronLeft className="size-4" strokeWidth={1.75} />
          </button>,
        )}
        {tip(
          '앞으로',
          'Alt →',
          <button className={ib} aria-label="앞으로" disabled={h.pos >= h.list.length - 1} onClick={() => step(1)}>
            <ChevronRight className="size-4" strokeWidth={1.75} />
          </button>,
        )}
        <nav aria-label="현재 위치" className="ml-2 flex min-w-0 items-center gap-1 text-sm">
          {crumbs.map((c, i) => (
            <Fragment key={i}>
              {i > 0 && <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />}
              {c.go ? (
                <button className="shrink-0 rounded px-1 text-muted-foreground hover:text-foreground" onClick={c.go}>
                  {c.label}
                </button>
              ) : (
                <span className={`truncate px-1 ${i === crumbs.length - 1 ? 'font-medium' : 'text-muted-foreground'}`} aria-current={i === crumbs.length - 1 ? 'page' : undefined}>
                  {c.label}
                </span>
              )}
            </Fragment>
          ))}
        </nav>
        <span className="flex-1" />
        {mode.kind !== 'none' &&
          tip(
            '오른쪽 패널',
            'Ctrl .',
            <button className={ib} aria-label="오른쪽 패널 접기·펴기" aria-pressed={infoOpen} onClick={toggleInfo}>
              <PanelRight className="size-4" strokeWidth={1.75} />
            </button>,
          )}
      </header>

      <div className="relative flex min-h-0 overflow-hidden">
        {sideOpen && (
          <div className={arr.side ? 'shrink-0 border-r' : 'absolute inset-y-0 left-0 z-20 border-r shadow-lg'}>
            <Sidebar subjects={subjects} unassigned={unassigned} active={active} sel={cur} chats={chats} onGo={goPlace} onCreated={created} onDeleted={load} />
          </div>
        )}
        {((sideTemp && !arr.side) || (infoTemp && !arr.info)) && <div className="absolute inset-0 z-10 bg-black/40" onClick={closeTemps} />}

        <main className="flex min-w-0 flex-1 flex-col">
          {/* 첫 로드 뒤 갱신이 실패하면 옛 상태가 남으므로 한 줄로 알린다 */}
          {error && (
            <div className="flex shrink-0 items-center gap-3 border-b px-6 py-2 text-xs">
              <span className="text-destructive">daemon 연결이 끊겼습니다. 목록이 최신이 아닐 수 있습니다. {error}</span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  load()
                  loadChats()
                }}
              >
                다시 연결
              </Button>
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-auto">
            {page === 'canvas' && !full ? (
              <CanvasSettings subjects={subjects} onImported={load} />
            ) : page === 'dashboard' && !full ? (
              <Dashboard
                subjects={subjects}
                onOpen={openSubject}
                onReview={(id) => {
                  select(id)
                  setReview(true)
                }}
              />
            ) : page === 'calendar' && !full ? (
              <Calendar subjects={subjects} onOpen={openSubject} />
            ) : note != null && subject ? (
              <NoteView key={note} id={note} subjectName={subject.name} onBack={() => setNote(null)} />
            ) : quiz && subject ? (
              <QuizRun key={JSON.stringify(quiz)} source={quiz} subjectName={subject.name} onBack={() => setQuiz(null)} />
            ) : review && subject ? (
              <Review
                key={`${subject.id}-${typeof review === 'object' ? review.id : 'due'}`}
                exam={typeof review === 'object' ? review : undefined}
                subjectId={subject.id}
                subjectName={subject.name}
                onBack={() => {
                  setReview(false)
                  load()
                }}
              />
            ) : chat != null && subject ? (
              <Chat
                key={chat}
                compact
                chat={chat}
                subjectName={subject.name}
                chats={chats}
                onOpen={setChat}
                onNew={() => setNewChat(true)}
                onBack={() => {
                  setChat(null)
                  // 대화에서 카드를 만들었을 수 있다 → 과목 카드 수 갱신
                  load()
                }}
                onChanged={loadChats}
                onDeleted={() => {
                  setChat(null)
                  loadChats()
                }}
              />
            ) : job?.read ? (
              <Reader key={job.lecture.id} lecture={job.lecture.id} no={job.lecture.no} subjectId={job.lecture.subject_id} backLabel={subject?.name ?? '과목 없음'} onBack={() => setJob(null)} />
            ) : job ? (
              <Processing
                key={job.job}
                lecture={job.lecture}
                job={job.job}
                backLabel={subject?.name ?? '과목 없음'}
                onBack={() => setJob(null)}
                onRetry={(j) => setJob({ ...job, job: j })}
                onRead={() => {
                  load()
                  setJob({ ...job, read: true })
                }}
              />
            ) : cur == null ? (
              <div className="flex max-w-md flex-col gap-3 p-6 pt-16">
                <h1 className="text-xl font-semibold">첫 과목을 만드세요</h1>
                <p className="text-muted-foreground">과목마다 수업 회차와 노트를 모읍니다.</p>
                <SubjectNameForm autoFocus withButton onCreated={created} />
              </div>
            ) : (
              <Subject
                key={String(cur)}
                subject={subject}
                lectures={lectures.filter((l) => (subject ? l.subject_id === subject.id : l.subject_id == null))}
                onOpen={(lecture, j) => setJob({ lecture, job: j, read: lecture.status === 'ready' })}
                onChanged={() => {
                  load()
                  loadChats()
                }}
                chats={chats}
                onOpenChat={setChat}
                onNewChat={() => setNewChat(true)}
                tab={tab}
                onTab={(t) => subjectId != null && setTabs((m) => ({ ...m, [subjectId]: t }))}
                onReview={() => setReview(true)}
                onExamReview={setReview}
                onQuiz={setQuiz}
                onNote={setNote}
              />
            )}
          </div>
        </main>

        {infoOpen && (
          <aside aria-label="이 화면의 정보" className={arr.info ? 'shrink-0 border-l' : 'absolute inset-y-0 right-0 z-20 border-l shadow-lg'}>
            <RightPanel
              mode={mode}
              subjects={subjects}
              lectures={lectures}
              chats={chats}
              onOpen={openSubject}
              onOpenChat={(id) => goPlace({ chat: id })}
              onNewChat={() => setNewChat(true)}
              onBeside={(t) => {
                closeTemps()
                openBeside(t)
              }}
              onOpenLecture={openLecture}
            />
          </aside>
        )}

        <Panes
          cols={arr.cols}
          overlay={arr.paneOverlay}
          first={panes[0]?.key ?? ''}
          onFocus={(key) => {
            clock.current++
            setPanes((ps) => ps.map((p) => (p.key === key ? { ...p, t: clock.current } : p)))
          }}
          onClose={closePane}
          onToggleStack={(key) => setPanes((ps) => ps.map((p) => (p.key === key ? { ...p, stack: !p.stack } : p)))}
          render={(p) =>
            p.target.kind === 'note' ? (
              <NoteView key={p.key} id={p.target.id} subjectName={p.subjectName} onBack={() => closePane(p.key)} />
            ) : (
              <Chat
                key={p.key}
                compact
                chat={p.target.id}
                subjectName={p.subjectName}
                chats={chats}
                onOpen={() => {}}
                onNew={() => setNewChat(true)}
                onBack={() => closePane(p.key)}
                onChanged={loadChats}
                onDeleted={() => {
                  closePane(p.key)
                  loadChats()
                }}
              />
            )
          }
        />
      </div>

      {subject && (
        <NewChatDialog
          key={subject.id}
          open={newChat}
          subjectId={subject.id}
          subjectName={subject.name}
          lectures={lectures.filter((l) => l.subject_id === subject.id)}
          onClose={() => setNewChat(false)}
          onCreated={(id) => {
            setNewChat(false)
            loadChats()
            setJob(null)
            setChat(id)
          }}
        />
      )}
    </div>
  )
}
