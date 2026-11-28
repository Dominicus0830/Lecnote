// 복습 화면: 오늘 복습할 카드를 한 장씩. Space로 답 보기, 1~4로 평가(다시/어려움/알맞음/쉬움), Esc로 나가기
import { useEffect, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { errText, getJson, postJson, type Card } from '@/lib/api'
import { span } from '@/lib/format'
import { CardText } from './Cards'

const RATINGS = ['다시', '어려움', '알맞음', '쉬움'] as const

/** 다음에 보여 줄 카드: 지금 복습 시각이 된 카드 먼저, 방금 본 카드는 다른 카드가 있으면 뒤로 */
function pick(list: Card[], last: number | null) {
  const now = Date.now() / 1000
  const ready = list.filter((c) => c.due <= now && c.id !== last)
  return ready[0] ?? list.find((c) => c.id !== last) ?? list[0] ?? null
}

export function Review({ subjectId, subjectName, onBack }: { subjectId: number; subjectName: string; onBack: () => void }) {
  const [list, setList] = useState<Card[] | null>(null)
  const [card, setCard] = useState<Card | null>(null)
  const [shown, setShown] = useState(false)
  // 평가한 카드 id (다시를 눌러 두 번 본 카드도 한 장)
  const [done, setDone] = useState<Set<number>>(new Set())
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = (last: number | null) =>
    getJson<Card[]>(`/cards?subject=${subjectId}&due=1`).then(
      (l) => {
        setList(l)
        setCard(pick(l, last))
        setShown(false)
      },
      (e) => setError(errText(e)),
    )
  useEffect(() => {
    load(null)
  }, [subjectId]) // eslint-disable-line react-hooks/exhaustive-deps

  const rate = (g: number) => {
    if (!card || !shown || pending) return
    setPending(true)
    postJson(`/cards/${card.id}/review`, { rating: g })
      .then(
        () => {
          setDone((s) => new Set(s).add(card.id))
          setError(null)
          return load(card.id)
        },
        (e) => setError(errText(e)),
      )
      .finally(() => setPending(false))
  }

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return
      if (e.key === 'Escape') onBack()
      else if ((e.code === 'Space' || e.key === 'Enter') && !shown && card) {
        e.preventDefault()
        setShown(true)
      } else if (/^Digit[1-4]$/.test(e.code)) rate(Number(e.code.slice(5)))
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <Button variant="ghost" size="icon-sm" aria-label={`${subjectName} 과목으로 돌아가기`} onClick={onBack}>
          <ArrowLeft strokeWidth={1.75} />
        </Button>
        <span className="text-muted-foreground">{subjectName}</span>
        <h1 className="text-lg font-semibold">복습</h1>
        {list && (
          <span className="ml-auto text-xs text-muted-foreground">
            마친 카드 <span className="font-mono">{done.size}</span> · 남은 카드 <span className="font-mono">{list.length}</span>
          </span>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center overflow-auto px-6 pt-16">
        {error && <p className="mb-4 text-xs text-destructive">{error}</p>}
        {!list && !error && <p className="text-muted-foreground">불러오는 중입니다.</p>}
        {list && !card && (
          <div className="flex flex-col items-center gap-3">
            <p className="text-lg font-semibold">오늘 복습을 마쳤습니다.</p>
            <p className="text-muted-foreground">
              {done.size > 0 ? (
                <>
                  카드 <span className="font-mono">{done.size}</span>장을 복습했습니다. 다음 복습 일정은 카드 탭에서 볼 수 있습니다.
                </>
              ) : (
                '지금 복습할 카드가 없습니다.'
              )}
            </p>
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
            <p className="text-xl leading-relaxed">
              <CardText card={card} hidden={!shown} />
            </p>
            {shown && card.back && <p className="border-t pt-6 text-lg leading-relaxed whitespace-pre-wrap">{card.back}</p>}

            {!shown ? (
              <div className="flex items-center gap-3">
                <Button onClick={() => setShown(true)}>답 보기</Button>
                <span className="text-xs text-muted-foreground">
                  <kbd>Space</kbd>
                </span>
              </div>
            ) : (
              <div className="grid grid-cols-4 gap-2" role="group" aria-label="얼마나 잘 기억했나요">
                {RATINGS.map((label, i) => (
                  <Button key={label} variant={i === 2 ? 'default' : 'outline'} disabled={pending} className="h-auto flex-col gap-0.5 py-2" onClick={() => rate(i + 1)}>
                    <span>{label}</span>
                    <span className="text-xs opacity-70">
                      <kbd className="mr-1 border-current/30">{i + 1}</kbd>
                      {card.preview && span(card.preview[i])}
                    </span>
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
