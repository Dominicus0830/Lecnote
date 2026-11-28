// 과목 홈 탭: 맨 위 "오늘 할 일"(복습·다음 시험·Canvas 마감), 최근 수업 회차, 약한 개념. 학습 대화 목록(ChatsTab)과 새 대화 창도 여기
import { useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { errText, getJson, postJson, weakCount, type CanvasItem, type Chat, type Exam, type Lecture, type Subject } from '@/lib/api'
import { dday, when } from '@/lib/format'
import { useProgress, WeakList } from './Progress'
import type { QuizSource } from './Quizzes'

const RECENT = 5
const ALL = 'all'
const no2 = (n: number | null | undefined) => (n != null ? String(n).padStart(2, '0') : '–')

function status(l: Lecture) {
  if (l.status === 'error') return <span className="text-destructive">실패</span>
  if (l.status === 'processing' || l.status === 'new') return <span className="text-foreground">처리 중</span>
  return l.slides > 0 ? (
    <span>
      교정 <span className="font-mono text-xs">{l.corrected}/{l.slides}</span>
    </span>
  ) : (
    '처리 완료'
  )
}

/** 목록 칸 머리글: 이름 + 오른쪽 작은 버튼 */
function Head({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
  return (
    <div className="flex h-8 items-center border-b">
      <h2 className="flex-1 text-xs text-muted-foreground">{title}</h2>
      {action && (
        <Button variant="ghost" size="sm" className="-mr-2 text-muted-foreground" onClick={onAction}>
          <Plus strokeWidth={1.75} />
          {action}
        </Button>
      )}
    </div>
  )
}

/** "오늘 할 일" 한 줄: 무엇 · 얼마나 · 바로 가는 버튼 */
function TodoRow({ label, detail, action, onAction, primary }: { label: string; detail: React.ReactNode; action: string; onAction: () => void; primary?: boolean }) {
  return (
    <li className="flex h-12 items-center gap-3 border-b">
      <span className="w-16 shrink-0 text-xs text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 truncate">{detail}</span>
      <Button size="sm" variant={primary ? 'default' : 'outline'} onClick={onAction}>
        {action}
      </Button>
    </li>
  )
}

/** 오늘 할 일: 복습할 카드, 가장 가까운 시험, 가장 가까운 Canvas 마감. 없는 줄은 그리지 않는다 (P7) */
function Today({ subject, onReview, onExams, onCanvas }: { subject: Subject; onReview: () => void; onExams: () => void; onCanvas: () => void }) {
  const [exam, setExam] = useState<Exam | null>(null)
  const [due, setDue] = useState<CanvasItem | null>(null)
  useEffect(() => {
    const today = new Date()
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
    getJson<Exam[]>(`/exams?subject=${subject.id}`).then((l) => setExam(l.find((e) => e.date && e.date >= iso) ?? null), () => {})
    if (subject.canvas_course != null)
      getJson<CanvasItem[]>(`/subjects/${subject.id}/canvas/items?kind=assignment`).then(
        (l) => setDue(l.find((a) => a.due_at && new Date(a.due_at).getTime() >= Date.now()) ?? null),
        () => {},
      )
  }, [subject.id, subject.canvas_course])
  const rows = [
    subject.due > 0 && (
      <TodoRow
        key="review"
        label="복습"
        detail={
          <>
            오늘 복습할 카드 <span className="font-mono">{subject.due}</span>장
          </>
        }
        action="복습 시작"
        onAction={onReview}
        primary
      />
    ),
    exam && (
      <TodoRow
        key="exam"
        label="시험"
        detail={
          <>
            {exam.name} <span className="font-mono text-xs">{dday(exam.date!)}</span>
            <span className="text-xs text-muted-foreground">
              {' · '}범위 카드 <span className="font-mono">{exam.cards}</span> · 문항 <span className="font-mono">{exam.questions}</span>
            </span>
          </>
        }
        action="시험 대비"
        onAction={onExams}
      />
    ),
    due && (
      <TodoRow
        key="canvas"
        label="마감"
        detail={
          <>
            {due.title}{' '}
            <span className="font-mono text-xs text-muted-foreground">
              {new Date(due.due_at!).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
            </span>
          </>
        }
        action="Canvas"
        onAction={onCanvas}
      />
    ),
  ].filter(Boolean)
  return (
    <section>
      <Head title="오늘 할 일" />
      {rows.length ? <ul>{rows}</ul> : <p className="py-3 text-muted-foreground">오늘 할 일이 없습니다.</p>}
    </section>
  )
}

/** 홈 아래 약한 개념 5개. 개념 기록이 없으면 그리지 않는다 (P7) */
function WeakConcepts({ subjectId, onProgress, onQuiz }: { subjectId: number; onProgress: () => void; onQuiz: (s: QuizSource) => void }) {
  const { data } = useProgress(subjectId)
  // 다 맞은 개념은 약한 개념이 아니다
  const weak = data?.concepts.filter((c) => weakCount(c) > 0) ?? []
  if (!weak.length) return null
  return (
    <section>
      <div className="flex h-8 items-center border-b">
        <h2 className="flex-1 text-xs text-muted-foreground">약한 개념</h2>
        <Button variant="ghost" size="sm" className="-mr-2 text-muted-foreground" onClick={onProgress}>
          진도 보기
        </Button>
      </div>
      <WeakList subjectId={subjectId} concepts={weak.slice(0, 5)} onQuiz={onQuiz} />
    </section>
  )
}

const ROW = 'flex h-10 w-full items-center gap-3 border-b text-left enabled:hover:bg-muted/60 disabled:cursor-default disabled:text-muted-foreground'

type Props = {
  subject: Subject
  lectures: Lecture[]
  onReview: () => void
  onProgress: () => void
  onExams: () => void
  onCanvas: () => void
  onQuiz: (s: QuizSource) => void
  onOpenLecture: (l: Lecture) => void
  onAddLecture: () => void
  onAllLectures: () => void
}

export function SubjectHome({ subject, lectures, onReview, onProgress, onExams, onCanvas, onQuiz, onOpenLecture, onAddLecture, onAllLectures }: Props) {
  const recent = [...lectures].sort((a, b) => (b.no ?? 0) - (a.no ?? 0) || b.id - a.id).slice(0, RECENT)
  return (
    <div className="flex flex-col gap-8">
      <Today subject={subject} onReview={onReview} onExams={onExams} onCanvas={onCanvas} />
      <section>
        <Head title="최근 수업 회차" action="회차 추가" onAction={onAddLecture} />
        {recent.length === 0 && <p className="py-3 text-muted-foreground">회차가 없습니다. 강의 영상이나 녹음 파일을 끌어다 놓으세요.</p>}
        <ul>
          {recent.map((l) => (
            <li key={l.id}>
              <button className={ROW} disabled={l.last_job == null} onClick={() => onOpenLecture(l)}>
                <span className="w-6 font-mono text-xs text-muted-foreground">{no2(l.no)}</span>
                <span className="min-w-0 flex-1 truncate">{l.title}</span>
                <span className="shrink-0 text-muted-foreground">{status(l)}</span>
              </button>
            </li>
          ))}
        </ul>
        {lectures.length > RECENT && (
          <button className="mt-2 text-xs text-muted-foreground hover:text-foreground" onClick={onAllLectures}>
            회차 <span className="font-mono">{lectures.length}</span>개 모두 보기
          </button>
        )}
      </section>
      <WeakConcepts subjectId={subject.id} onProgress={onProgress} onQuiz={onQuiz} />
    </div>
  )
}

/** 학습 대화 메뉴: 대화 전부(최근 먼저) + 새 대화. 대화를 누르면 대화 화면으로 */
export function ChatsTab({ chats, lectures, onOpenChat, onNewChat }: { chats: Chat[] | null; lectures: Lecture[]; onOpenChat: (id: number) => void; onNewChat: () => void }) {
  const noOf = (id: number | null) => lectures.find((l) => l.id === id)?.no
  return (
    <section>
      <Head title="학습 대화" action="새 대화" onAction={onNewChat} />
      {!chats && <p className="py-3 text-muted-foreground">불러오는 중입니다.</p>}
      {chats?.length === 0 && <p className="py-3 text-muted-foreground">대화가 없습니다. 회차 내용을 묻거나 카드·퀴즈·정리본을 만들게 해 보세요.</p>}
      <ul>
        {chats?.map((c) => (
          <li key={c.id}>
            <button className={ROW} onClick={() => onOpenChat(c.id)}>
              <span className="min-w-0 flex-1 truncate">{c.title || '새 대화'}</span>
              {c.busy && <span className="shrink-0 text-xs text-muted-foreground">답하는 중</span>}
              <span className="w-20 shrink-0 text-xs text-muted-foreground" title={c.lecture_title ?? undefined}>
                {c.lecture_id != null ? (
                  <>
                    <span className="font-mono">{no2(noOf(c.lecture_id))}</span>회차
                  </>
                ) : (
                  '과목 전체'
                )}
              </span>
              <span className="w-12 shrink-0 text-right font-mono text-xs text-muted-foreground">{when(c.last_active_at)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** 새 대화: 범위(과목 전체 / 회차 하나)만 고르면 끝. 제목은 첫 메시지로 자동 */
export function NewChatDialog({
  open,
  subjectId,
  subjectName,
  lectures,
  onClose,
  onCreated,
}: {
  open: boolean
  subjectId: number
  subjectName: string
  lectures: Lecture[]
  onClose: () => void
  onCreated: (id: number) => void
}) {
  const [scope, setScope] = useState(ALL)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const ready = lectures.filter((l) => l.status === 'ready').sort((a, b) => (b.no ?? 0) - (a.no ?? 0))
  const close = () => {
    setScope(ALL)
    setError(null)
    onClose()
  }
  const create = () => {
    setPending(true)
    postJson<{ id: number }>('/chats', { subject_id: subjectId, lecture_id: scope === ALL ? null : Number(scope) })
      .then(
        (r) => {
          setScope(ALL)
          setError(null)
          onCreated(r.id)
        },
        (e) => setError(errText(e)),
      )
      .finally(() => setPending(false))
  }
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>새 대화</DialogTitle>
          <DialogDescription>Claude가 읽을 범위를 고르세요. 범위 밖의 노트는 읽지 않습니다.</DialogDescription>
        </DialogHeader>
        <Select value={scope} onValueChange={setScope}>
          <SelectTrigger aria-label="범위" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{subjectName} 전체</SelectItem>
            {ready.map((l) => (
              <SelectItem key={l.id} value={String(l.id)}>
                {l.no != null ? `${String(l.no).padStart(2, '0')} · ` : ''}
                {l.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {ready.length < lectures.length && <p className="text-xs text-muted-foreground">처리가 끝난 회차만 고를 수 있습니다.</p>}
        {error && <p className="text-xs text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            취소
          </Button>
          <Button disabled={pending} onClick={create}>
            대화 시작
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
