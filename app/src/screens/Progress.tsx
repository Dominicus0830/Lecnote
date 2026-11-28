// 진도 탭: 카드·퀴즈 합계, 최근 7일 복습 막대, 개념별 결과(틀린 비율 막대, 약한 순), 회차별 진도 표. 약한 개념 목록(WeakList)은 과목 홈도 같이 쓴다
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { errText, getJson, weakRate, type ConceptStat, type Progress as ProgressT } from '@/lib/api'

/** 과목 진도 불러오기 (홈과 진도 탭이 같이 쓴다) */
export function useProgress(subjectId: number) {
  const [data, setData] = useState<ProgressT | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = () =>
    getJson<ProgressT>(`/progress?subject=${subjectId}`).then(
      (p) => {
        setData(p)
        setError(null)
      },
      (e) => setError(`진도를 불러오지 못했습니다. ${errText(e)}`),
    )
  useEffect(() => {
    load()
  }, [subjectId]) // eslint-disable-line react-hooks/exhaustive-deps
  return { data, error, load }
}

/** 개념 한 줄: 이름, 틀린 비율 막대, 근거 수 */
export function WeakList({ concepts }: { concepts: ConceptStat[] }) {
  return (
    <ul>
      {concepts.map((c) => {
        const r = weakRate(c)
        const parts = [c.questions > 0 && `문항 ${c.wrong_questions}/${c.questions} 틀림`, c.cards > 0 && `카드 ${c.again_cards}/${c.cards} 다시`].filter(Boolean)
        return (
          <li key={c.name} className="flex h-10 items-center gap-3 border-b">
            <span className="min-w-0 flex-1 truncate" title={c.name}>
              {c.name}
            </span>
            <span className="h-1 w-24 shrink-0 overflow-hidden rounded-sm bg-border" aria-hidden>
              <span className="block h-1 w-full origin-left bg-muted-foreground" style={{ transform: `scaleX(${r})` }} />
            </span>
            <span className="w-10 shrink-0 text-right font-mono text-xs">{Math.round(r * 100)}%</span>
            <span className="w-44 shrink-0 text-right text-xs text-muted-foreground">{parts.join(' · ')}</span>
          </li>
        )
      })}
    </ul>
  )
}

const DAYS = ['일', '월', '화', '수', '목', '금', '토']

export function Progress({ subjectId }: { subjectId: number }) {
  const { data, error, load } = useProgress(subjectId)
  if (error)
    return (
      <p className="flex items-center gap-3 py-3 text-destructive">
        {error}
        <Button variant="ghost" size="sm" onClick={load}>
          다시 불러오기
        </Button>
      </p>
    )
  if (!data) return <p className="py-3 text-muted-foreground">불러오는 중입니다.</p>
  const max = Math.max(1, ...data.reviews_7d)
  const today = new Date().getDay()
  const total7 = data.reviews_7d.reduce((a, b) => a + b, 0)
  return (
    <div className="flex flex-col gap-8">
      <div className="grid grid-cols-3 gap-6">
        <section className="flex flex-col gap-1">
          <h2 className="text-xs text-muted-foreground">암기 카드</h2>
          <p className="text-lg">
            <span className="font-mono">{data.cards}</span>장
          </p>
          <p className="text-xs text-muted-foreground">
            오늘 복습 <span className="font-mono">{data.due}</span>장
          </p>
        </section>
        <section className="flex flex-col gap-1">
          <h2 className="text-xs text-muted-foreground">퀴즈</h2>
          <p className="text-lg">
            {data.attempted === 0 ? (
              <span className="text-muted-foreground">푼 문항 없음</span>
            ) : (
              <>
                <span className="font-mono">{Math.round((data.correct / data.attempted) * 100)}</span>% 맞힘
              </>
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            푼 문항 <span className="font-mono">{data.attempted}</span>개 중 최근 풀이 <span className="font-mono">{data.correct}</span>개 맞음
          </p>
        </section>
        <section className="flex flex-col gap-1">
          <h2 className="text-xs text-muted-foreground">
            최근 7일 복습 <span className="font-mono">{total7}</span>번
          </h2>
          <div className="flex h-10 items-end gap-1" role="img" aria-label={`최근 7일 복습 ${data.reviews_7d.join(', ')}번 (오늘이 마지막)`}>
            {data.reviews_7d.map((n, i) => (
              <span key={i} className={`flex-1 rounded-sm ${i === 6 ? 'bg-foreground' : 'bg-muted-foreground/50'}`} style={{ height: `${Math.max(2, (n / max) * 40)}px` }} title={`${n}번`} />
            ))}
          </div>
          <div className="flex gap-1 text-xs text-muted-foreground" aria-hidden>
            {data.reviews_7d.map((_, i) => (
              <span key={i} className="flex-1 text-center">
                {i === 6 ? '오늘' : DAYS[(today - 6 + i + 7) % 7]}
              </span>
            ))}
          </div>
        </section>
      </div>

      <section>
        <div className="flex h-8 items-center border-b">
          <h2 className="flex-1 text-xs text-muted-foreground">개념별 결과 (약한 순)</h2>
          <span className="text-xs text-muted-foreground">마지막 풀이·평가 기준 틀린 비율</span>
        </div>
        {data.concepts.length === 0 ? (
          <p className="py-3 text-muted-foreground">개념 정보가 있는 카드나 문항을 풀면 여기에 쌓입니다. 학습 대화에서 만든 카드와 퀴즈에는 개념이 붙습니다.</p>
        ) : (
          <WeakList concepts={data.concepts} />
        )}
      </section>

      {data.lectures.length > 0 && (
        <section>
          <h2 className="flex h-8 items-center border-b text-xs text-muted-foreground">회차별</h2>
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-16">회차</TableHead>
                <TableHead>제목</TableHead>
                <TableHead className="w-20 text-right">교정</TableHead>
                <TableHead className="w-16 text-right">카드</TableHead>
                <TableHead className="w-28 text-right">퀴즈 맞힘</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.lectures.map((l) => (
                <TableRow key={l.id} className="h-8 hover:bg-transparent">
                  <TableCell className="font-mono text-xs text-muted-foreground">{l.no != null ? String(l.no).padStart(2, '0') : '–'}</TableCell>
                  <TableCell className="max-w-0 truncate" title={l.title}>
                    {l.title}
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs text-muted-foreground">{l.slides > 0 ? `${l.corrected}/${l.slides}` : '–'}</TableCell>
                  <TableCell className="text-right font-mono text-xs text-muted-foreground">{l.cards || '–'}</TableCell>
                  <TableCell className="text-right font-mono text-xs text-muted-foreground">
                    {l.questions === 0 ? '–' : l.attempted === 0 ? <span className="font-sans">풀지 않음</span> : `${l.correct}/${l.attempted}`}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}
    </div>
  )
}
