// 과목 홈 탭: 맨 위 오늘 복습 줄, 아래 최근 수업 회차와 학습 대화를 나란히, 맨 아래 약한 개념. 새 대화 만들기(범위 = 과목 전체 또는 회차 하나)
import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { errText, postJson, weakCount, type Chat, type Lecture, type Subject } from '@/lib/api'
import { when } from '@/lib/format'
import { useProgress, WeakList } from './Progress'
import type { QuizSource } from './Quizzes'

const RECENT = 3
const ALL = 'all'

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
function Head({ title, action, onAction }: { title: string; action: string; onAction: () => void }) {
  return (
    <div className="flex h-8 items-center border-b">
      <h2 className="flex-1 text-xs text-muted-foreground">{title}</h2>
      <Button variant="ghost" size="sm" className="-mr-2 text-muted-foreground" onClick={onAction}>
        <Plus strokeWidth={1.75} />
        {action}
      </Button>
    </div>
  )
}

/** 홈 맨 위 한 줄: 오늘 복습할 카드 수 + 복습 시작. 카드가 없으면 그리지 않는다 (P7, 안내는 카드 탭에) */
function ReviewRow({ subject, onReview, onCards }: { subject: Subject; onReview: () => void; onCards: () => void }) {
  if (subject.cards === 0) return null
  return (
    <div className="col-span-2 flex h-12 items-center gap-3">
      {subject.due > 0 ? (
        <>
          <p className="flex-1">
            오늘 복습할 카드 <span className="font-mono">{subject.due}</span>장
          </p>
          <Button onClick={onReview}>복습 시작</Button>
        </>
      ) : (
        <>
          <p className="flex-1 text-muted-foreground">
            오늘 복습할 카드가 없습니다. 전체 카드 <span className="font-mono">{subject.cards}</span>장
          </p>
          <Button variant="ghost" size="sm" className="-mr-2 text-muted-foreground" onClick={onCards}>
            카드 보기
          </Button>
        </>
      )}
    </div>
  )
}

/** 홈 아래 약한 개념 5개. 개념 기록이 없으면 그리지 않는다 (P7) */
function WeakConcepts({ subjectId, onProgress, onQuiz }: { subjectId: number; onProgress: () => void; onQuiz: (s: QuizSource) => void }) {
  const { data } = useProgress(subjectId)
  // 다 맞은 개념은 약한 개념이 아니다
  const weak = data?.concepts.filter((c) => weakCount(c) > 0) ?? []
  if (!weak.length) return null
  return (
    <section className="col-span-2">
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

type Props = {
  subject: Subject
  onReview: () => void
  onCards: () => void
  onProgress: () => void
  onQuiz: (s: QuizSource) => void
  lectures: Lecture[]
  /** null = 아직 불러오는 중 */
  chats: Chat[] | null
  onOpenLecture: (l: Lecture) => void
  onAddLecture: () => void
  onAllLectures: () => void
  onOpenChat: (id: number) => void
  onNewChat: () => void
}

export function SubjectHome({ subject, onReview, onCards, onProgress, onQuiz, lectures, chats, onOpenLecture, onAddLecture, onAllLectures, onOpenChat, onNewChat }: Props) {
  const [allChats, setAllChats] = useState(false)
  const recent = [...lectures].sort((a, b) => (b.no ?? 0) - (a.no ?? 0) || b.id - a.id).slice(0, RECENT)
  const row = 'flex h-10 w-full items-center gap-3 border-b text-left enabled:hover:bg-muted/60 disabled:cursor-default disabled:text-muted-foreground'
  const noOf = (id: number | null) => lectures.find((l) => l.id === id)?.no
  const shownChats = chats && (allChats ? chats : chats.slice(0, 6))
  return (
    <div className="grid grid-cols-2 gap-x-6 gap-y-4">
      <ReviewRow subject={subject} onReview={onReview} onCards={onCards} />
      <section>
        <Head title="수업 회차" action="회차 추가" onAction={onAddLecture} />
        {recent.length === 0 && <p className="py-3 text-muted-foreground">회차가 없습니다. 강의 영상이나 녹음 파일을 끌어다 놓으세요.</p>}
        <ul>
          {recent.map((l) => (
            <li key={l.id}>
              <button className={row} disabled={l.last_job == null} onClick={() => onOpenLecture(l)}>
                <span className="w-6 font-mono text-xs text-muted-foreground">{l.no != null ? String(l.no).padStart(2, '0') : '–'}</span>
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

      <section>
        <Head title="학습 대화" action="새 대화" onAction={onNewChat} />
        {!shownChats && <p className="py-3 text-muted-foreground">불러오는 중입니다.</p>}
        {chats?.length === 0 && <p className="py-3 text-muted-foreground">대화가 없습니다. 회차 내용을 묻거나 요약·예상 문제를 만들어 보세요.</p>}
        <ul>
          {shownChats?.map((c) => {
            const no = noOf(c.lecture_id)
            return (
              <li key={c.id}>
                <button className={row} onClick={() => onOpenChat(c.id)}>
                  <span className="min-w-0 flex-1 truncate">{c.title || '새 대화'}</span>
                  {c.lecture_id != null && (
                    <span className="shrink-0 text-xs text-muted-foreground" title={c.lecture_title ?? undefined}>
                      <span className="font-mono">{no != null ? String(no).padStart(2, '0') : '–'}</span>회차
                    </span>
                  )}
                  <span className="shrink-0 font-mono text-xs text-muted-foreground">{when(c.last_active_at)}</span>
                </button>
              </li>
            )
          })}
        </ul>
        {chats && chats.length > 6 && !allChats && (
          <button className="mt-2 text-xs text-muted-foreground hover:text-foreground" onClick={() => setAllChats(true)}>
            대화 <span className="font-mono">{chats.length}</span>개 모두 보기
          </button>
        )}
      </section>
      <WeakConcepts subjectId={subject.id} onProgress={onProgress} onQuiz={onQuiz} />
    </div>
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
