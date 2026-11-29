// 앱 셸: 아이콘 줄(대시보드·과목·캘린더·Canvas) + 과목 목록 + 오른쪽 화면 (과목 → 홈/회차/카드, 회차 → 처리 중 또는 노트 리더, 학습 대화, 카드 복습, 퀴즈 풀이, 노트). 아직 없는 화면은 메뉴에도 안 보인다 (P7)
import { useEffect, useState } from 'react'
import { CalendarDays, LayoutDashboard, Library, School } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { errText, getJson, type Chat as ChatT, type Lecture, type Subject as SubjectT } from '@/lib/api'
import { Chat } from '@/screens/Chat'
import { Processing } from '@/screens/Processing'
import { Reader } from '@/screens/Reader'
import { Calendar } from '@/screens/Calendar'
import { CanvasSettings } from '@/screens/CanvasSettings'
import { Dashboard } from '@/screens/Dashboard'
import { NoteView } from '@/screens/Notes'
import { QuizRun } from '@/screens/QuizRun'
import type { QuizSource } from '@/screens/Quizzes'
import { Review } from '@/screens/Review'
import { Sidebar, SubjectNameForm, type Sel } from '@/screens/Sidebar'
import { Subject, type Tab } from '@/screens/Subject'
import { NewChatDialog } from '@/screens/SubjectHome'

/** 회차를 열면: 처리가 끝났으면 리더, 아니면 처리 중 화면 */
type Job = { lecture: Lecture; job: number; read: boolean }
const LAST = 'lecnote.subject'
const PANEL = 'lecnote.panel'
const PAGE = 'lecnote.page'
/** 아이콘 줄 화면. subject = 과목 화면(과목 패널 + 과목 메뉴) */
type Page = 'dashboard' | 'subject' | 'calendar' | 'canvas'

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
  /** 아이콘 줄에서 고른 화면 (앱을 다시 열어도 기억, 처음은 대시보드) */
  const [page, setPage0] = useState<Page>(() => (localStorage.getItem(PAGE) as Page | null) ?? 'dashboard')
  const setPage = (p: Page) => {
    localStorage.setItem(PAGE, p)
    setPage0(p)
  }
  /** 과목 패널 펼침 (앱을 다시 열어도 기억) */
  const [panel, setPanel] = useState(() => localStorage.getItem(PANEL) !== 'closed')
  const setPanelOpen = (o: boolean) => {
    localStorage.setItem(PANEL, o ? 'open' : 'closed')
    setPanel(o)
  }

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
    window.addEventListener('focus', f)
    return () => window.removeEventListener('focus', f)
  }, [])

  // 처리 중인 회차가 있으면 3초마다 목록 갱신 (로컬 호출이라 부담 없음)
  const busy = lectures.some((l) => l.status === 'processing' || l.status === 'new')
  useEffect(() => {
    if (!busy) return
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [busy])

  const select = (s: Sel) => {
    setPage('subject')
    setSel(s)
    setJob(null)
    setChat(null)
    setReview(false)
    setQuiz(null)
    setNote(null)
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

  const created = (s: SubjectT) => {
    load()
    select(s.id)
  }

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

  // 리더·대화·복습·퀴즈·노트는 읽기에 집중: 과목 패널을 접어 본문 폭을 확보한다
  const full = !!job?.read || chat != null || review || !!quiz || note != null
  /** 아이콘 줄의 "과목": 전체 화면이면 과목 화면으로 돌아가며 패널을 열고, 아니면 패널을 접었다 편다 */
  const closeFull = () => {
    setJob(null)
    setChat(null)
    setReview(false)
    setQuiz(null)
    setNote(null)
  }
  const onRail = () => {
    if (full || page !== 'subject') {
      closeFull()
      setPage('subject')
      setPanelOpen(true)
    } else setPanelOpen(!panel)
  }
  const go = (p: Page) => {
    closeFull()
    setPage(p)
  }
  /** 대시보드·캘린더에서 과목(과 그 메뉴)으로 */
  const openSubject = (id: number, t?: Tab) => {
    select(id)
    if (t) setTabs((m) => ({ ...m, [id]: t }))
  }
  const onSubjectPage = page === 'subject' && !full
  const rail = (on: boolean) =>
    `flex w-12 flex-col items-center gap-1 rounded-md py-2 text-[11px] transition-colors ${on ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'}`
  return (
    <div className="flex h-dvh">
      {/* 아이콘 줄 (RustRover·Canvas 왼쪽 막대처럼) */}
      <nav aria-label="앱" className="flex w-14 shrink-0 flex-col items-center gap-1 border-r bg-surface py-3">
        <button aria-pressed={page === 'dashboard' && !full} className={rail(page === 'dashboard' && !full)} onClick={() => go('dashboard')}>
          <LayoutDashboard className="size-5" strokeWidth={1.75} />
          대시보드
        </button>
        <button aria-pressed={onSubjectPage} aria-label="과목 (다시 누르면 과목 목록 접기)" className={rail(onSubjectPage)} onClick={onRail}>
          <Library className="size-5" strokeWidth={1.75} />
          과목
        </button>
        <button aria-pressed={page === 'calendar' && !full} className={rail(page === 'calendar' && !full)} onClick={() => go('calendar')}>
          <CalendarDays className="size-5" strokeWidth={1.75} />
          캘린더
        </button>
        <button aria-pressed={page === 'canvas' && !full} aria-label="Canvas 연결" className={rail(page === 'canvas' && !full)} onClick={() => go('canvas')}>
          <School className="size-5" strokeWidth={1.75} />
          Canvas
        </button>
      </nav>
      {panel && onSubjectPage && <Sidebar subjects={subjects} unassigned={unassigned} sel={cur} onSelect={select} onCreated={created} onDeleted={load} onCollapse={() => setPanelOpen(false)} />}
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
              tab={(subjectId != null && tabs[subjectId]) || 'home'}
              onTab={(t) => subjectId != null && setTabs((m) => ({ ...m, [subjectId]: t }))}
              onReview={() => setReview(true)}
              onExamReview={setReview}
              onQuiz={setQuiz}
              onNote={setNote}
            />
          )}
        </div>
      </main>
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
