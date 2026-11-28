// 카드 탭: 과목의 암기 카드 목록(앞면·답, 종류, 회차, 다음 복습) + 직접 추가·고치기·삭제. 카드 글 표시(CardText)는 복습 화면과 같이 쓴다
import { useEffect, useRef, useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { del, errText, getJson, patchJson, postJson, type Card } from '@/lib/api'
import { clozeParts, dueLabel, inlineParts } from '@/lib/format'

const AREA =
  'w-full resize-none rounded-lg border border-input bg-transparent px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring dark:bg-input/30'
/** 연구 문서 G: 답이 이보다 길면 사실 하나로 나눌 수 있는지 알린다 (저장은 막지 않음) */
const LONG_ANSWER = 40

/** `코드`는 코드 조각으로. oneLine이면 줄바꿈을 공백으로 (표 한 줄) */
function Inline({ text, oneLine }: { text: string; oneLine?: boolean }) {
  return inlineParts(oneLine ? text.replace(/\s*\n\s*/g, ' ') : text).map((p, i) =>
    p.code ? (
      <code key={i} className="rounded-sm bg-muted px-1 font-mono text-[0.875em]">
        {p.text}
      </code>
    ) : (
      <span key={i}>{p.text}</span>
    ),
  )
}

/** 카드 앞면. cloze 빈칸은 `hidden`이면 가리고, 아니면 밑줄로 드러낸다 (초록은 쓰지 않음: 강조색은 주 동작만) */
export function CardText({ card, hidden, oneLine }: { card: Pick<Card, 'kind' | 'front'>; hidden: boolean; oneLine?: boolean }) {
  const wrap = oneLine ? 'whitespace-nowrap' : 'whitespace-pre-wrap'
  if (card.kind !== 'cloze')
    return (
      <span className={wrap}>
        <Inline text={card.front} oneLine={oneLine} />
      </span>
    )
  return (
    <span className={wrap}>
      {clozeParts(card.front).map((p, i) =>
        !p.blank ? (
          <Inline key={i} text={p.text} oneLine={oneLine} />
        ) : hidden ? (
          <span key={i} className="mx-1 inline-block min-w-12 border-b-2 border-muted-foreground align-baseline">
            <span className="sr-only">빈칸</span>&nbsp;
          </span>
        ) : (
          <span key={i} className={oneLine ? 'font-medium' : 'font-semibold underline decoration-1 underline-offset-4'}>
            <Inline text={p.text} oneLine={oneLine} />
          </span>
        ),
      )}
    </span>
  )
}

type Draft = { kind: 'qa' | 'cloze'; front: string; back: string }
const EMPTY: Draft = { kind: 'qa', front: '', back: '' }
/** 저장할 수 있는 상태인지 (서버 검사와 같은 기준의 앞부분) */
const ready = (d: Draft) => !!d.front.trim() && (d.kind === 'cloze' ? /\{\{\s*\S[\s\S]*?\}\}/.test(d.front) : !!d.back.trim())

/** 카드 입력칸. Ctrl+Enter로 저장 */
function CardForm({
  value,
  onChange,
  onSubmit,
  lockKind,
  frontRef,
}: {
  value: Draft
  onChange: (d: Draft) => void
  onSubmit: () => void
  lockKind?: boolean
  frontRef?: React.Ref<HTMLTextAreaElement>
}) {
  const key = (e: React.KeyboardEvent) => {
    if (e.ctrlKey && e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      onSubmit()
    }
  }
  return (
    <div className="flex flex-col gap-2">
      {!lockKind && (
        <div aria-label="카드 종류" className="flex gap-1">
          {(['qa', 'cloze'] as const).map((k) => (
            <Button key={k} size="sm" aria-pressed={value.kind === k} variant={value.kind === k ? 'secondary' : 'ghost'} onClick={() => onChange({ ...value, kind: k })}>
              {k === 'qa' ? '질문 · 답' : '빈칸'}
            </Button>
          ))}
        </div>
      )}
      <textarea
        ref={frontRef}
        aria-label={value.kind === 'qa' ? '질문' : '빈칸 문장'}
        rows={2}
        className={AREA}
        placeholder={value.kind === 'qa' ? '질문' : '가릴 부분 하나를 {{ }}로 감싸세요. 예: {{cin}}은 표준 입력 스트림이다'}
        value={value.front}
        onChange={(e) => onChange({ ...value, front: e.target.value })}
        onKeyDown={key}
      />
      <textarea
        aria-label={value.kind === 'qa' ? '답' : '보충 설명'}
        rows={2}
        className={AREA}
        placeholder={value.kind === 'qa' ? '답' : '보충 설명 (선택)'}
        value={value.back}
        onChange={(e) => onChange({ ...value, back: e.target.value })}
        onKeyDown={key}
      />
      {value.kind === 'qa' && value.back.trim().length > LONG_ANSWER && <p className="text-xs text-muted-foreground">답이 깁니다. 사실 하나로 나눌 수 있는지 보세요.</p>}
    </div>
  )
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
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

/** 하루 새 카드·복습 한도. 비우면 제한 없음, 칸을 벗어나거나 Enter면 저장 */
function DailyLimits({ subjectId, limits, onChanged }: { subjectId: number; limits: [number | null, number | null]; onChanged: () => void }) {
  const [vals, setVals] = useState(limits.map((v) => (v == null ? '' : String(v))))
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  useEffect(() => setVals(limits.map((v) => (v == null ? '' : String(v)))), [limits[0], limits[1]]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = () => {
    const nums = vals.map((v) => (v.trim() === '' ? null : Number(v)))
    if (nums.some((n) => n != null && (!Number.isInteger(n) || n < 0 || n > 9999))) return setError('0~9999 사이 정수를 적거나 비워 두세요.')
    if (nums[0] === limits[0] && nums[1] === limits[1]) return
    patchJson(`/subjects/${subjectId}/limits`, { new_per_day: nums[0], reviews_per_day: nums[1] }).then(
      () => {
        setError(null)
        setSaved(true)
        setTimeout(() => setSaved(false), 2000)
        onChanged()
      },
      (e) => setError(`한도를 저장하지 못했습니다. ${errText(e)}`),
    )
  }
  const field = (i: 0 | 1, label: string) => (
    <label className="flex items-center gap-2">
      <span>{label}</span>
      <Input
        inputMode="numeric"
        className="h-7 w-24 text-right font-mono"
        placeholder="제한 없음"
        aria-label={`${label} (비우면 제한 없음)`}
        value={vals[i]}
        onChange={(e) => setVals(i === 0 ? [e.target.value, vals[1]] : [vals[0], e.target.value])}
        onBlur={save}
        onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && save()}
      />
      <span>장</span>
    </label>
  )
  return (
    <section className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        <h2>하루 학습량</h2>
        {field(0, '새 카드')}
        {field(1, '복습')}
        {saved && <span>저장했습니다.</span>}
      </div>
      <p className="text-xs text-muted-foreground">비우면 제한 없음. 오늘 이미 본 카드("다시")는 한도와 상관없이 끝까지 나옵니다.</p>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </section>
  )
}

export function Cards({
  subjectId,
  limits,
  due,
  onReview,
  onChanged,
}: {
  subjectId: number
  limits: [number | null, number | null]
  /** 오늘 복습할 카드 (서버가 하루 한도를 적용한 수) */
  due: number
  onReview: () => void
  onChanged: () => void
}) {
  const [cards, setCards] = useState<Card[] | null>(null)
  /** 목록 자리 오류 (불러오기·삭제 실패). 문장은 동작별로 앞에 붙인다 */
  const [loadError, setLoadError] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<{ card: Card; draft: Draft } | null>(null)
  const [editError, setEditError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<Card | null>(null)
  const front = useRef<HTMLTextAreaElement>(null)

  const load = () =>
    getJson<Card[]>(`/cards?subject=${subjectId}`).then(
      (l) => {
        setCards(l)
        setLoadError(null)
      },
      (e) => setLoadError(`카드를 불러오지 못했습니다. ${errText(e)}`),
    )
  useEffect(() => {
    load()
  }, [subjectId]) // eslint-disable-line react-hooks/exhaustive-deps
  const changed = () => {
    load()
    onChanged()
  }

  const add = () => {
    if (busy || !ready(draft)) return
    setBusy(true)
    postJson<{ added: number; duplicate: number; invalid: { reason: string }[] }>('/cards', { subject_id: subjectId, cards: [draft] })
      .then(
        (r) => {
          if (r.invalid.length) return setError(r.invalid[0].reason)
          if (r.duplicate) return setError('같은 앞면의 카드가 이미 있습니다.')
          setDraft({ ...EMPTY, kind: draft.kind })
          setError(null)
          changed()
          front.current?.focus()
        },
        (e) => setError(`카드를 추가하지 못했습니다. ${errText(e)}`),
      )
      .finally(() => setBusy(false))
  }
  const save = () => {
    if (!editing || busy || !ready(editing.draft)) return
    setBusy(true)
    patchJson(`/cards/${editing.card.id}`, { front: editing.draft.front, back: editing.draft.back })
      .then(
        () => {
          setEditing(null)
          changed()
        },
        (e) => setEditError(`저장하지 못했습니다. ${errText(e)}`),
      )
      .finally(() => setBusy(false))
  }
  const remove = () => {
    if (!deleting || busy) return
    setBusy(true)
    del(`/cards/${deleting.id}`)
      .then(
        () => {
          setDeleting(null)
          changed()
        },
        (e) => {
          setDeleting(null)
          setLoadError(`카드를 삭제하지 못했습니다. ${errText(e)}`)
        },
      )
      .finally(() => setBusy(false))
  }

  const today = new Date()
  return (
    <div className="flex flex-col gap-6">
      <DailyLimits subjectId={subjectId} limits={limits} onChanged={onChanged} />
      <section className="flex max-w-xl flex-col gap-2">
        <h2 className="text-xs text-muted-foreground">카드 추가</h2>
        <CardForm value={draft} onChange={setDraft} onSubmit={add} frontRef={front} />
        {error && <p className="text-xs text-destructive">{error}</p>}
        <div className="flex items-center gap-3">
          <Button size="sm" disabled={busy || !ready(draft)} onClick={add}>
            추가
          </Button>
          <span className="text-xs text-muted-foreground">
            <kbd>Ctrl</kbd> <kbd>Enter</kbd>
          </span>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex h-8 items-center gap-3 border-b">
          <h2 className="flex-1 text-xs text-muted-foreground">
            {cards && (
              <>
                카드 <span className="font-mono">{cards.length}</span>장
                {due > 0 && (
                  <>
                    {' · '}오늘 복습 <span className="font-mono">{due}</span>장
                  </>
                )}
              </>
            )}
          </h2>
          {due > 0 && (
            <Button size="sm" onClick={onReview}>
              복습 시작
            </Button>
          )}
        </div>
        {loadError && (
          <p className="flex items-center gap-3 py-3 text-destructive">
            {loadError}
            <Button variant="ghost" size="sm" onClick={load}>
              다시 불러오기
            </Button>
          </p>
        )}
        {!cards && !loadError && <p className="py-3 text-muted-foreground">불러오는 중입니다.</p>}
        {cards?.length === 0 && <p className="py-3 text-muted-foreground">카드가 없습니다. 위에서 직접 만들거나 학습 대화에서 "카드 만들기"를 써 보세요.</p>}
        {!!cards?.length && (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>앞면 · 답</TableHead>
                <TableHead className="w-14">종류</TableHead>
                <TableHead className="w-14">회차</TableHead>
                <TableHead className="w-20 text-right">다음 복습</TableHead>
                <TableHead className="w-16 text-right">틀린 수</TableHead>
                <TableHead className="w-20" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {[...cards].reverse().map((c) => (
                <TableRow key={c.id} className="h-12">
                  <TableCell className="max-w-0">
                    <div className="truncate">
                      <CardText card={c} hidden={false} oneLine />
                    </div>
                    {c.back && (
                      <div className="truncate text-xs text-muted-foreground">
                        <Inline text={c.back} oneLine />
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{c.kind === 'qa' ? '질문' : '빈칸'}</TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground">{c.lecture_no != null ? String(c.lecture_no).padStart(2, '0') : '–'}</TableCell>
                  <TableCell className="text-right text-muted-foreground">{c.reps === 0 ? '새 카드' : dueLabel(c.due, today)}</TableCell>
                  <TableCell className="text-right font-mono text-xs text-muted-foreground">{c.lapses}</TableCell>
                  <TableCell className="text-right">
                    <IconButton
                      label="카드 고치기"
                      onClick={() => {
                        setEditError(null)
                        setEditing({ card: c, draft: { kind: c.kind, front: c.front, back: c.back } })
                      }}
                    >
                      <Pencil strokeWidth={1.75} />
                    </IconButton>
                    <IconButton label="카드 삭제" onClick={() => setDeleting(c)}>
                      <Trash2 strokeWidth={1.75} />
                    </IconButton>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>카드 고치기</DialogTitle>
            <DialogDescription>복습 기록은 그대로 남습니다.</DialogDescription>
          </DialogHeader>
          {editing && <CardForm lockKind value={editing.draft} onChange={(d) => setEditing({ ...editing, draft: d })} onSubmit={save} />}
          {editError && <p className="text-xs text-destructive">{editError}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>
              취소
            </Button>
            <Button disabled={busy || !editing || !ready(editing.draft)} onClick={save}>
              저장
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>이 카드를 삭제할까요?</DialogTitle>
            <DialogDescription>복습 기록도 함께 지워집니다.</DialogDescription>
          </DialogHeader>
          {deleting && (
            <p className="truncate rounded-md bg-muted px-3 py-2">
              <CardText card={deleting} hidden={false} oneLine />
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              취소
            </Button>
            <Button variant="destructive" disabled={busy} onClick={remove}>
              카드 삭제
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
