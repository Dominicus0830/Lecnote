// 카드 탭: 과목의 암기 카드 목록(앞면, 종류, 회차, 다음 복습) + 직접 추가·고치기·삭제. 카드 글 표시(CardText)는 복습 화면과 같이 쓴다
import { useEffect, useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { del, errText, getJson, patchJson, postJson, type Card } from '@/lib/api'
import { clozeParts, dueLabel } from '@/lib/format'

const AREA =
  'w-full resize-none rounded-lg border border-input bg-transparent px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring dark:bg-input/30'

/** 카드 앞면. cloze 빈칸은 `hidden`이면 가리고, 아니면 강조해서 보인다 */
export function CardText({ card, hidden }: { card: Pick<Card, 'kind' | 'front'>; hidden: boolean }) {
  if (card.kind !== 'cloze') return <span className="whitespace-pre-wrap">{card.front}</span>
  return (
    <span className="whitespace-pre-wrap">
      {clozeParts(card.front).map((p, i) =>
        !p.blank ? (
          <span key={i}>{p.text}</span>
        ) : hidden ? (
          <span key={i} className="mx-0.5 inline-block min-w-12 border-b-2 border-muted-foreground align-baseline" aria-label="빈칸">
            &nbsp;
          </span>
        ) : (
          <span key={i} className="font-semibold text-primary">
            {p.text}
          </span>
        ),
      )}
    </span>
  )
}

type Draft = { kind: 'qa' | 'cloze'; front: string; back: string }
const EMPTY: Draft = { kind: 'qa', front: '', back: '' }

/** 카드 입력칸. Ctrl+Enter로 저장 */
function CardForm({ value, onChange, onSubmit, lockKind }: { value: Draft; onChange: (d: Draft) => void; onSubmit: () => void; lockKind?: boolean }) {
  const key = (e: React.KeyboardEvent) => {
    if (e.ctrlKey && e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      onSubmit()
    }
  }
  return (
    <div className="flex flex-col gap-2">
      {!lockKind && (
        <div role="radiogroup" aria-label="카드 종류" className="flex gap-1">
          {(['qa', 'cloze'] as const).map((k) => (
            <Button key={k} size="sm" role="radio" aria-checked={value.kind === k} variant={value.kind === k ? 'secondary' : 'ghost'} onClick={() => onChange({ ...value, kind: k })}>
              {k === 'qa' ? '질문 · 답' : '빈칸'}
            </Button>
          ))}
        </div>
      )}
      <textarea
        aria-label={value.kind === 'qa' ? '질문' : '빈칸 문장'}
        rows={2}
        className={AREA}
        placeholder={value.kind === 'qa' ? '질문' : '가릴 부분을 {{ }}로 감싸세요. 예: {{cin}}은 표준 입력 스트림이다'}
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
    </div>
  )
}

export function Cards({ subjectId, onReview, onChanged }: { subjectId: number; onReview: () => void; onChanged: () => void }) {
  const [cards, setCards] = useState<Card[] | null>(null)
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ card: Card; draft: Draft } | null>(null)
  const [editError, setEditError] = useState<string | null>(null)

  const load = () => getJson<Card[]>(`/cards?subject=${subjectId}`).then(setCards, (e) => setError(errText(e)))
  useEffect(() => {
    load()
  }, [subjectId]) // eslint-disable-line react-hooks/exhaustive-deps
  const changed = () => {
    load()
    onChanged()
  }

  const add = () =>
    postJson<{ added: number; duplicate: number; invalid: { reason: string }[] }>('/cards', { subject_id: subjectId, cards: [draft] }).then(
      (r) => {
        if (r.invalid.length) return setError(r.invalid[0].reason)
        if (r.duplicate) return setError('같은 앞면의 카드가 이미 있습니다.')
        setDraft({ ...EMPTY, kind: draft.kind })
        setError(null)
        changed()
      },
      (e) => setError(errText(e)),
    )
  const save = () =>
    editing &&
    patchJson(`/cards/${editing.card.id}`, { front: editing.draft.front, back: editing.draft.back }).then(
      () => {
        setEditing(null)
        changed()
      },
      (e) => setEditError(errText(e)),
    )
  const remove = (c: Card) => del(`/cards/${c.id}`).then(changed, (e) => setError(errText(e)))

  const today = new Date()
  const due = cards?.filter((c) => dueLabel(c.due, today) === '오늘').length ?? 0
  return (
    <div className="flex flex-col gap-6">
      <section className="flex max-w-xl flex-col gap-2">
        <h2 className="text-xs text-muted-foreground">카드 추가</h2>
        <CardForm value={draft} onChange={setDraft} onSubmit={add} />
        {error && <p className="text-xs text-destructive">{error}</p>}
        <div className="flex items-center gap-3">
          <Button size="sm" disabled={!draft.front.trim()} onClick={add}>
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
            카드 <span className="font-mono">{cards?.length ?? 0}</span>장
            {due > 0 && (
              <>
                {' · '}오늘 복습 <span className="font-mono">{due}</span>장
              </>
            )}
          </h2>
          {due > 0 && (
            <Button size="sm" variant="ghost" className="-mr-2" onClick={onReview}>
              복습 시작
            </Button>
          )}
        </div>
        {!cards && !error && <p className="py-3 text-muted-foreground">불러오는 중입니다.</p>}
        {cards?.length === 0 && <p className="py-3 text-muted-foreground">카드가 없습니다. 위에서 직접 만들거나 학습 대화에서 "카드 만들기"를 써 보세요.</p>}
        {!!cards?.length && (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>앞면</TableHead>
                <TableHead className="w-14">종류</TableHead>
                <TableHead className="w-14">회차</TableHead>
                <TableHead className="w-20 text-right">다음 복습</TableHead>
                <TableHead className="w-16 text-right">틀린 수</TableHead>
                <TableHead className="w-16" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {[...cards].reverse().map((c) => (
                <TableRow key={c.id} className="h-8">
                  <TableCell className="max-w-0 truncate" title={c.back || undefined}>
                    <CardText card={c} hidden={false} />
                  </TableCell>
                  <TableCell className="text-muted-foreground">{c.kind === 'qa' ? '질문' : '빈칸'}</TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground">{c.lecture_no != null ? String(c.lecture_no).padStart(2, '0') : '–'}</TableCell>
                  <TableCell className="text-right text-muted-foreground">{c.reps === 0 ? '새 카드' : dueLabel(c.due, today)}</TableCell>
                  <TableCell className="text-right font-mono text-xs text-muted-foreground">{c.lapses}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="카드 고치기"
                      onClick={() => {
                        setEditError(null)
                        setEditing({ card: c, draft: { kind: c.kind, front: c.front, back: c.back } })
                      }}
                    >
                      <Pencil strokeWidth={1.75} />
                    </Button>
                    <Button variant="ghost" size="icon-sm" aria-label="카드 삭제" onClick={() => remove(c)}>
                      <Trash2 strokeWidth={1.75} />
                    </Button>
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
            <Button onClick={save}>저장</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
