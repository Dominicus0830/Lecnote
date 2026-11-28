// 복습 화면: 오늘 복습할 카드를 한 장씩. Space로 답 보기, 1~4로 평가(다시/어려움/알맞음/쉬움), Z로 마지막 평가 되돌리기, Esc로 나가기. "다시" 카드는 10분 뒤에 다시 나온다
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { errText, getJson, postJson, type Card } from '@/lib/api'
import { span } from '@/lib/format'
import { CardText } from './Cards'

const RATINGS = ['다시', '어려움', '알맞음', '쉬움'] as const

/** 지금 볼 카드: 복습 시각이 된 카드 중 방금 본 카드가 아닌 것 먼저. 다 아직이면 null (기다림) */
function pick(list: Card[], last: number | null, now: number) {
  const ready = list.filter((c) => c.due <= now)
  return ready.find((c) => c.id !== last) ?? ready[0] ?? null
}

export function Review({
  subjectId,
  subjectName,
  exam,
  onBack,
}: {
  subjectId: number
  subjectName: string
  /** 시험 범위 몰아 복습: 복습 시각과 상관없이 범위 카드 전부, 다시가 아니면 이번 복습에서 뺀다 */
  exam?: { id: number; title: string }
  onBack: () => void
}) {
  const [list, setList] = useState<Card[] | null>(null)
  const [card, setCard] = useState<Card | null>(null)
  const [last, setLast] = useState<number | null>(null)
  const [shown, setShown] = useState(false)
  /** 평가한 카드 id. "마친 카드"는 이 중 목록에서 빠진 것만 */
  const [rated, setRated] = useState<Set<number>>(new Set())
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now() / 1000)
  /** 방금 평가한 카드 (한 번만 되돌릴 수 있다) */
  const [undoable, setUndoable] = useState<number | null>(null)
  /** 몰아 복습에서 이번에 끝낸 카드 (다시가 아닌 평가) */
  const cleared = useRef<Set<number>>(new Set())
  const url = exam ? `/exams/${exam.id}/cards` : `/cards?subject=${subjectId}&due=1`
  /** 몰아 복습은 끝낸 카드를 빼고, 복습 시각을 보지 않는다 */
  const fresh = (l: Card[]) => (exam ? l.filter((c) => !cleared.current.has(c.id)).map((c) => ({ ...c, due: 0 })) : l)

  const load = (prev: number | null) =>
    getJson<Card[]>(url).then(
      (all) => {
        const l = fresh(all)
        const t = Date.now() / 1000
        setList(l)
        setNow(t)
        setLast(prev)
        setCard(pick(l, prev, t))
        setShown(false)
        setError(null)
      },
      (e) => setError(`카드를 불러오지 못했습니다. ${errText(e)}`),
    )
  useEffect(() => {
    load(null)
  }, [subjectId]) // eslint-disable-line react-hooks/exhaustive-deps

  // 기다리는 카드만 남으면 가장 이른 카드 시각에 맞춰 다시 고른다
  const waiting = list && !card ? list : []
  const next = waiting.length ? Math.min(...waiting.map((c) => c.due)) : null
  useEffect(() => {
    if (next == null) return
    const t = setTimeout(() => {
      const t2 = Date.now() / 1000
      setNow(t2)
      if (list) setCard(pick(list, last, t2))
    }, Math.max(1000, (next - Date.now() / 1000) * 1000 + 500))
    return () => clearTimeout(t)
  }, [next, list, last])

  const rate = (g: number) => {
    if (!card || !shown || pending) return
    setPending(true)
    postJson(`/cards/${card.id}/review`, { rating: g })
      .then(
        () => {
          setRated((s) => new Set(s).add(card.id))
          if (exam && g > 1) cleared.current.add(card.id)
          setUndoable(card.id)
          return load(card.id)
        },
        (e) => setError(`평가를 저장하지 못했습니다. ${errText(e)}`),
      )
      .finally(() => setPending(false))
  }

  /** 마지막 평가를 되돌리고 그 카드를 다시 앞면부터 */
  const undo = () => {
    if (undoable == null || pending) return
    const id = undoable
    setPending(true)
    postJson(`/cards/${id}/undo`, {})
      .then(() => {
        cleared.current.delete(id)
        return getJson<Card[]>(url).then(fresh)
      })
      .then(
        (l) => {
          setList(l)
          setNow(Date.now() / 1000)
          setCard(l.find((c) => c.id === id) ?? null)
          setShown(false)
          setUndoable(null)
          setError(null)
        },
        (e) => setError(`되돌리지 못했습니다. ${errText(e)}`),
      )
      .finally(() => setPending(false))
  }

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return
      // 포커스된 버튼의 Space/Enter는 그 버튼이 처리한다 (돌아가기를 누르려다 답이 열리지 않게)
      if (e.target instanceof HTMLButtonElement && (e.code === 'Space' || e.key === 'Enter')) return
      if (e.key === 'Escape') onBack()
      else if (e.code === 'KeyZ') undo()
      else if ((e.code === 'Space' || e.key === 'Enter') && !shown && card) {
        e.preventDefault()
        setShown(true)
      } else if (/^(Digit|Numpad)[1-4]$/.test(e.code)) rate(Number(e.code.slice(-1)))
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })

  const finished = list ? [...rated].filter((id) => !list.some((c) => c.id === id)).length : 0
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <Button variant="ghost" size="icon-sm" aria-label={`${subjectName} 과목으로 돌아가기`} onClick={onBack}>
          <ArrowLeft strokeWidth={1.75} />
        </Button>
        <span className="text-muted-foreground">{subjectName}</span>
        <h1 className="truncate text-lg font-semibold">{exam ? `${exam.title} 범위 복습` : '복습'}</h1>
        {undoable != null && (
          <Button variant="ghost" size="sm" className="ml-auto text-muted-foreground" disabled={pending} onClick={undo}>
            되돌리기 <kbd>Z</kbd>
          </Button>
        )}
        {list && (
          <span className={`text-xs text-muted-foreground ${undoable == null ? 'ml-auto' : ''}`}>
            마친 카드 <span className="font-mono">{finished}</span> · 남은 카드 <span className="font-mono">{list.length}</span>
          </span>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center overflow-auto px-6 pt-16" aria-live="polite">
        {error && (
          <p className="mb-4 flex items-center gap-3 text-xs text-destructive">
            {error}
            {!list && (
              <Button variant="ghost" size="sm" onClick={() => load(null)}>
                다시 불러오기
              </Button>
            )}
          </p>
        )}
        {!list && !error && <p className="text-muted-foreground">불러오는 중입니다.</p>}
        {list && !card && list.length > 0 && next != null && (
          <div className="flex flex-col items-center gap-3">
            <p className="text-muted-foreground">
              다시 볼 카드 <span className="font-mono">{list.length}</span>장이 <span className="font-mono">{span(Math.max(60, next - now))}</span> 뒤에 나옵니다.
            </p>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setCard(list.find((c) => c.due === next) ?? list[0])}>
                지금 보기
              </Button>
              <Button variant="ghost" onClick={onBack}>
                돌아가기
              </Button>
            </div>
          </div>
        )}
        {list && list.length === 0 && (
          <div className="flex flex-col items-center gap-3">
            {rated.size > 0 ? (
              <>
                <p className="text-lg font-semibold">오늘 복습을 마쳤습니다.</p>
                <p className="text-muted-foreground">
                  카드 <span className="font-mono">{rated.size}</span>장을 복습했습니다. 다음 복습 일정은 카드 탭에서 볼 수 있습니다.
                </p>
              </>
            ) : (
              <p className="text-muted-foreground">지금 복습할 카드가 없습니다.</p>
            )}
            <Button variant="outline" onClick={onBack}>
              돌아가기
            </Button>
          </div>
        )}
        {card && (
          <div className="flex w-full max-w-2xl flex-col gap-6">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span>{card.kind === 'qa' ? '질문' : '빈칸'}</span>
              {card.lecture_no != null && (
                <span>
                  <span className="font-mono">{String(card.lecture_no).padStart(2, '0')}</span>회차
                  {card.slide_no != null && <span className="font-mono"> #{card.slide_no}</span>}
                </span>
              )}
              {card.reps === 0 && <span>새 카드</span>}
            </div>
            <p className="text-lg">
              <CardText card={card} hidden={!shown} />
            </p>
            {shown && card.back && (
              <p className="border-t pt-6 text-read">
                <CardText card={{ kind: 'qa', front: card.back }} hidden={false} />
              </p>
            )}

            {!shown ? (
              <div className="flex items-center gap-3">
                <Button onClick={() => setShown(true)}>답 보기</Button>
                <span className="text-xs text-muted-foreground">
                  <kbd>Space</kbd>
                </span>
              </div>
            ) : (
              <div className="grid grid-cols-4 gap-2" role="group" aria-label="얼마나 잘 기억했나요">
                {RATINGS.map((label, i) => {
                  const main = i === 2
                  return (
                    <Button
                      key={label}
                      // 답을 보면 알맞음에 포커스: Space/Enter = 알맞음 (Anki와 같음)
                      autoFocus={main}
                      variant={main ? 'default' : 'outline'}
                      disabled={pending}
                      className="h-auto flex-col gap-1 py-2"
                      onClick={() => rate(i + 1)}
                    >
                      <span>{label}</span>
                      <span className={`text-xs ${main ? 'text-primary-foreground' : 'text-muted-foreground'}`}>
                        <kbd className="mr-1 border-current/40 text-current">{i + 1}</kbd>
                        {card.preview && span(card.preview[i])}
                      </span>
                    </Button>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
