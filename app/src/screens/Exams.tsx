// 시험 대비 탭: 시험(중간·기말·퀴즈) 등록(이름·날짜·범위 회차) → 범위 학습 자료 만들기(웹 검색 허용 대화)·카드 몰아 복습·범위 문항 풀기·모의고사, 과목 전체 학습 자료
import { useEffect, useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { del, errText, getJson, patchJson, postJson, type Chat, type Exam, type Lecture, type Note } from '@/lib/api'
import { dday, mmdd } from '@/lib/format'
import type { QuizSource } from './Quizzes'

const no2 = (n: number | null) => (n != null ? String(n).padStart(2, '0') : '–')

/** 범위 회차를 "03회차 제목 (lecture_id 12)"로 — Claude가 바로 도구에 넣을 수 있게 */
const rangeText = (ids: number[], lectures: Lecture[]) =>
  ids
    .map((id) => lectures.find((l) => l.id === id))
    .filter((l): l is Lecture => !!l)
    .map((l) => `${no2(l.no)}회차 ${l.title} (lecture_id ${l.id})`)
    .join(', ')

function guidePrompt(e: Exam | null, lectures: Lecture[]) {
  const base =
    '범위의 정리본·교정본·슬라이드·카드·퀴즈와 약한 개념(list_concepts)을 근거로 하고, 강의에 없는 배경·예시·흔한 실수는 필요할 때만 웹 검색으로 보충해줘(출처 주소 표시).'
  return e
    ? `「${e.name}」(${e.date ?? '날짜 미정'}) 시험 대비 학습 자료를 만들어 save_note(kind guide, exam_id ${e.id})로 저장해줘. 범위: ${rangeText(e.lectures, lectures)}. ${base}`
    : `이 과목 전체 학습 자료를 만들어 save_note(kind guide)로 저장해줘. 모든 처리된 회차가 범위야. ${base}`
}
const mockPrompt = (e: Exam, lectures: Lecture[]) =>
  `「${e.name}」 범위로 모의고사 10문항을 만들어 save_quiz로 저장해줘. 제목은 "${e.name} 모의고사". 문항마다 lecture_id를 범위 회차로 넣어줘. 범위: ${rangeText(e.lectures, lectures)}.`

type Draft = { name: string; date: string; lectures: number[] }

/** 시험 추가·고치기 창 */
function ExamDialog({
  open,
  initial,
  lectures,
  onClose,
  onSave,
}: {
  open: boolean
  initial: Draft
  lectures: Lecture[]
  onClose: () => void
  onSave: (d: Draft) => Promise<void>
}) {
  const [d, setD] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (open) {
      setD(initial)
      setError(null)
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (id: number) => setD({ ...d, lectures: d.lectures.includes(id) ? d.lectures.filter((x) => x !== id) : [...d.lectures, id] })
  const save = () => {
    if (!d.name.trim() || busy) return
    setBusy(true)
    onSave(d)
      .then(onClose, (e) => setError(`저장하지 못했습니다. ${errText(e)}`))
      .finally(() => setBusy(false))
  }
  const sorted = [...lectures].sort((a, b) => (a.no ?? 0) - (b.no ?? 0))
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{initial.name ? '시험 고치기' : '시험 추가'}</DialogTitle>
          <DialogDescription>범위 회차의 카드·문항·학습 자료를 이 시험 기준으로 모읍니다. 날짜를 넣으면 범위 카드의 다음 복습이 시험 전날을 넘지 않게 당겨집니다.</DialogDescription>
        </DialogHeader>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">이름</span>
          <Input autoFocus value={d.name} placeholder="중간고사" onChange={(e) => setD({ ...d, name: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">날짜 (선택)</span>
          <Input type="date" value={d.date} onChange={(e) => setD({ ...d, date: e.target.value })} />
        </label>
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-xs text-muted-foreground">범위 회차</legend>
          {sorted.length === 0 && <p className="text-muted-foreground">회차가 없습니다.</p>}
          <div className="flex max-h-56 flex-col gap-1 overflow-auto">
            {sorted.map((l) => (
              <label key={l.id} className="flex h-8 items-center gap-2 rounded-md px-1 hover:bg-muted/60">
                <input type="checkbox" checked={d.lectures.includes(l.id)} onChange={() => toggle(l.id)} className="size-4 accent-[var(--primary)]" />
                <span className="w-6 font-mono text-xs text-muted-foreground">{no2(l.no)}</span>
                <span className="min-w-0 flex-1 truncate">{l.title}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {error && <p className="text-xs text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            취소
          </Button>
          <Button disabled={!d.name.trim() || busy} onClick={save}>
            저장
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function Exams({
  subjectId,
  lectures,
  onReview,
  onQuiz,
  onNote,
}: {
  subjectId: number
  lectures: Lecture[]
  onReview: (e: { id: number; title: string }) => void
  onQuiz: (s: QuizSource) => void
  onNote: (id: number) => void
}) {
  const [exams, setExams] = useState<Exam[] | null>(null)
  const [guides, setGuides] = useState<Note[]>([])
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<Exam | 'new' | null>(null)
  const [deleting, setDeleting] = useState<Exam | null>(null)
  /** 만드는 중인 일: 키("guide-3", "guide-all", "mock-3") → 대화 id */
  const [running, setRunning] = useState<Record<string, number>>({})

  const load = () => {
    getJson<Exam[]>(`/exams?subject=${subjectId}`).then(
      (e) => {
        setExams(e)
        setError(null)
      },
      (e) => setError(`시험을 불러오지 못했습니다. ${errText(e)}`),
    )
    getJson<Note[]>(`/notes?subject=${subjectId}`).then((n) => setGuides(n.filter((x) => x.kind === 'guide')), () => {})
  }
  useEffect(() => {
    load()
  }, [subjectId]) // eslint-disable-line react-hooks/exhaustive-deps

  // 만드는 중인 대화가 끝나면 목록을 다시 읽는다 (5초마다)
  const keys = Object.keys(running)
  useEffect(() => {
    if (!keys.length) return
    const t = setInterval(() => {
      Object.entries(running).forEach(([k, chat]) =>
        getJson<{ chat: Chat }>(`/chats/${chat}`).then(
          (r) => {
            if (r.chat.busy) return
            setRunning((m) => {
              const { [k]: _, ...rest } = m // eslint-disable-line @typescript-eslint/no-unused-vars
              return rest
            })
            load()
          },
          () => {},
        ),
      )
    }, 5000)
    return () => clearInterval(t)
  }, [keys.join()]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Claude에게 맡긴다: 과목 범위 대화를 만들고 요청을 보낸다. 학습 자료는 웹 검색 허용 대화 */
  const start = (key: string, text: string, web: boolean) => {
    if (running[key]) return
    setError(null)
    postJson<{ id: number }>('/chats', { subject_id: subjectId, web })
      .then((c) => postJson(`/chats/${c.id}/messages`, { text }).then(() => setRunning((m) => ({ ...m, [key]: c.id }))))
      .catch((e) => setError(`시작하지 못했습니다. ${errText(e)}`))
  }

  const save = (d: Draft) => {
    const body = { subject_id: subjectId, name: d.name, date: d.date || null, lectures: d.lectures }
    return (editing && editing !== 'new' ? patchJson(`/exams/${editing.id}`, body) : postJson('/exams', body)).then(load)
  }
  const remove = () => {
    if (!deleting) return
    del(`/exams/${deleting.id}`).then(
      () => {
        setDeleting(null)
        load()
      },
      (e) => {
        setDeleting(null)
        setError(`시험을 삭제하지 못했습니다. ${errText(e)}`)
      },
    )
  }

  const ready = lectures.filter((l) => l.status === 'ready')
  const guideList = (exam: number | null) =>
    guides
      .filter((g) => g.exam_id === exam)
      .map((g) => (
        <li key={g.id}>
          <button className="flex h-8 w-full items-center gap-3 text-left hover:text-foreground" onClick={() => onNote(g.id)}>
            <span className="min-w-0 flex-1 truncate underline-offset-4 hover:underline">{g.title}</span>
            <span className="font-mono text-xs text-muted-foreground">{mmdd(g.created_at)}</span>
          </button>
        </li>
      ))
  const busyNote = (key: string) => running[key] != null && <span className="text-xs text-muted-foreground">Claude가 만드는 중입니다. 학습 대화에서 진행을 볼 수 있습니다.</span>

  return (
    <div className="flex flex-col gap-6">
      {error && <p className="text-xs text-destructive">{error}</p>}

      <section className="flex flex-col gap-2">
        <div className="flex h-8 items-center border-b">
          <h2 className="flex-1 text-xs text-muted-foreground">시험</h2>
          <Button variant="ghost" size="sm" className="-mr-2 text-muted-foreground" onClick={() => setEditing('new')}>
            <Plus strokeWidth={1.75} />
            시험 추가
          </Button>
        </div>
        {!exams && !error && <p className="py-3 text-muted-foreground">불러오는 중입니다.</p>}
        {exams?.length === 0 && <p className="py-3 text-muted-foreground">시험이 없습니다. 중간·기말·퀴즈를 추가하고 범위 회차를 고르세요.</p>}
        {exams?.map((e) => (
          <article key={e.id} className="flex flex-col gap-3 border-b py-4">
            <div className="flex items-center gap-3">
              <h3 className="text-lg font-semibold">{e.name}</h3>
              {e.date && (
                <span className="text-muted-foreground">
                  <span className="font-mono text-xs">{e.date}</span> <span className="font-mono text-xs text-foreground">{dday(e.date)}</span>
                </span>
              )}
              <span className="ml-auto flex">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label="시험 고치기" onClick={() => setEditing(e)}>
                      <Pencil strokeWidth={1.75} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>시험 고치기</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label="시험 삭제" onClick={() => setDeleting(e)}>
                      <Trash2 strokeWidth={1.75} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>시험 삭제</TooltipContent>
                </Tooltip>
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              범위{' '}
              {e.lectures.length === 0
                ? '없음 (시험 고치기에서 회차를 고르세요)'
                : e.lectures
                    .map((id) => lectures.find((l) => l.id === id))
                    .filter(Boolean)
                    .map((l) => `${no2(l!.no)}회차`)
                    .join(', ')}
              {' · '}카드 <span className="font-mono">{e.cards}</span>장 · 문항 <span className="font-mono">{e.questions}</span>개
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" disabled={e.lectures.length === 0 || running[`guide-${e.id}`] != null} onClick={() => start(`guide-${e.id}`, guidePrompt(e, lectures), true)}>
                학습 자료 만들기
              </Button>
              <Button size="sm" variant="outline" disabled={e.cards === 0} onClick={() => onReview({ id: e.id, title: e.name })}>
                카드 몰아 복습
              </Button>
              <Button size="sm" variant="outline" disabled={e.questions === 0} onClick={() => onQuiz({ exam: e.id, title: `${e.name} 범위 문항` })}>
                범위 문항 풀기
              </Button>
              <Button size="sm" variant="outline" disabled={e.lectures.length === 0 || running[`mock-${e.id}`] != null} onClick={() => start(`mock-${e.id}`, mockPrompt(e, lectures), false)}>
                모의고사 만들기
              </Button>
              {busyNote(`guide-${e.id}`) || busyNote(`mock-${e.id}`)}
            </div>
            {guides.some((g) => g.exam_id === e.id) && <ul className="text-muted-foreground">{guideList(e.id)}</ul>}
          </article>
        ))}
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex h-8 items-center border-b">
          <h2 className="flex-1 text-xs text-muted-foreground">과목 전체 학습 자료</h2>
          <Button
            variant="ghost"
            size="sm"
            className="-mr-2 text-muted-foreground"
            disabled={ready.length === 0 || running['guide-all'] != null}
            onClick={() => start('guide-all', guidePrompt(null, lectures), true)}
          >
            <Plus strokeWidth={1.75} />
            만들기
          </Button>
        </div>
        {busyNote('guide-all')}
        {guides.some((g) => g.exam_id == null) ? (
          <ul className="text-muted-foreground">{guideList(null)}</ul>
        ) : (
          <p className="py-3 text-muted-foreground">아직 없습니다. 만든 자료는 HTML로 저장하거나 PDF로 인쇄할 수 있습니다.</p>
        )}
      </section>

      <ExamDialog
        open={editing != null}
        initial={editing && editing !== 'new' ? { name: editing.name, date: editing.date ?? '', lectures: editing.lectures } : { name: '', date: '', lectures: [] }}
        lectures={lectures}
        onClose={() => setEditing(null)}
        onSave={save}
      />
      <Dialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{deleting?.name} 시험을 삭제할까요?</DialogTitle>
            <DialogDescription>카드·문항·학습 자료는 지워지지 않습니다.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              취소
            </Button>
            <Button variant="destructive" onClick={remove}>
              시험 삭제
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
