// 진도 탭: 카드(오늘 복습 + 앞으로 7일 예정), 퀴즈(처음 풀 때 맞힘), 개념별 결과(약한 순, 틀린 문항 풀기), 회차별 표. 약한 개념 목록(WeakList)은 과목 홈도 같이 쓴다
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { errText, getJson, weakRate, type ConceptStat, type Progress as ProgressT } from '@/lib/api'
import type { QuizSource } from './Quizzes'

/** 과목 진도 불러오기 (홈과 진도 탭이 같이 쓴다. 화면을 열 때마다 새로 읽음) */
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

/** 개념 한 줄: 이름, 틀린 비율 막대, 근거 수, 틀린 문항이 있으면 바로 풀기 */
export function WeakList({ subjectId, concepts, onQuiz }: { subjectId: number; concepts: ConceptStat[]; onQuiz: (s: QuizSource) => void }) {
  return (
    <ul>
      {concepts.map((c) => {
        const r = weakRate(c)
        return (
          <li key={c.name} className="flex h-10 items-center gap-3 border-b">
            <span className="min-w-0 flex-1 truncate" title={c.name}>
              {c.name}
            </span>
            <span className="h-1 w-24 shrink-0 overflow-hidden rounded-sm bg-border" aria-hidden>
              <span className="block h-1 w-full origin-left bg-muted-foreground" style={{ transform: `scaleX(${r})` }} />
            </span>
            <span className="w-10 shrink-0 text-right font-mono text-xs" aria-label={`틀린 비율 ${Math.round(r * 100)}%`}>
              {Math.round(r * 100)}%
            </span>
            <span className="w-40 shrink-0 text-right text-xs text-muted-foreground">
              {c.questions > 0 && (
                <>
                  문항 <span className="font-mono">{c.wrong_questions}/{c.questions}</span> 틀림
                </>
              )}
              {c.questions > 0 && c.cards > 0 && ' · '}
              {c.cards > 0 && (
                <>
                  카드 <span className="font-mono">{c.again_cards}/{c.cards}</span> 잊음
                </>
              )}
            </span>
            <span className="w-28 shrink-0 text-right">
              {c.wrong_questions > 0 && (
                <Button variant="ghost" size="sm" className="-mr-2" onClick={() => onQuiz({ wrong: subjectId, concept: c.name, title: `${c.name} 틀린 문항` })}>
                  틀린 문항 풀기
                </Button>
              )}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

const DAYS = ['일', '월', '화', '수', '목', '금', '토']
const dayLabel = (k: number, today: number) => (k === 0 ? '오늘' : k === 1 ? '내일' : DAYS[(today + k) % 7])

export function Progress({ subjectId, onReview, onQuiz }: { subjectId: number; onReview: () => void; onQuiz: (s: QuizSource) => void }) {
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
  const today = new Date().getDay()
  const empty = data.cards === 0 && data.questions === 0
  return (
    <div className="flex flex-col gap-8">
      {empty ? (
        <p className="text-muted-foreground">카드나 퀴즈가 아직 없습니다.</p>
      ) : (
        <div className="grid grid-cols-[1fr_1fr_2fr] gap-6">
          <section className="flex flex-col gap-1">
            <h2 className="text-xs text-muted-foreground">오늘 복습할 카드</h2>
            <p className="text-lg">
              <span className="font-mono">{data.due}</span>장
            </p>
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <span>
                전체 <span className="font-mono">{data.cards}</span>장
              </span>
              {data.due > 0 && (
                <Button size="sm" className="ml-auto" onClick={onReview}>
                  복습 시작
                </Button>
              )}
            </p>
          </section>
          <section className="flex flex-col gap-1">
            <h2 className="text-xs text-muted-foreground">퀴즈 처음 풀 때 맞힘</h2>
            <p className="text-lg">
              {data.attempted === 0 ? <span className="text-muted-foreground">푼 문항 없음</span> : <span className="font-mono">{Math.round((data.correct / data.attempted) * 100)}%</span>}
            </p>
            <p className="text-xs text-muted-foreground">
              전체 <span className="font-mono">{data.questions}</span>문항 중 <span className="font-mono">{data.attempted}</span>문항 풂
            </p>
          </section>
          <section className="flex flex-col gap-1">
            <h2 className="text-xs text-muted-foreground">앞으로 7일 복습 예정</h2>
            <ol className="grid grid-cols-7 gap-1">
              {data.upcoming_7d.map((n, k) => (
                <li key={k} className="flex flex-col items-center gap-1 rounded-sm bg-muted/60 py-2" aria-label={`${dayLabel(k, today)} ${n}장`}>
                  <span className={`font-mono ${n === 0 ? 'text-muted-foreground' : ''}`}>{n}</span>
                  <span className="text-xs text-muted-foreground">{dayLabel(k, today)}</span>
                </li>
              ))}
            </ol>
          </section>
        </div>
      )}

      {!empty && (
        <section>
          <div className="flex h-8 items-center border-b">
            <h2 className="flex-1 text-xs text-muted-foreground">개념별 결과 (약한 순)</h2>
            <span className="text-xs text-muted-foreground">틀린 문항 목록·하루 이상 지난 복습 기준</span>
          </div>
          {data.concepts.length ? <WeakList subjectId={subjectId} concepts={data.concepts} onQuiz={onQuiz} /> : <p className="py-3 text-muted-foreground">개념이 붙은 카드나 문항을 풀면 여기에 쌓입니다.</p>}
        </section>
      )}

      {data.lectures.length > 0 && (
        <section>
          <h2 id="lecture-progress" className="flex h-8 items-center border-b text-xs text-muted-foreground">
            회차별
          </h2>
          <Table aria-labelledby="lecture-progress">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-16">회차</TableHead>
                <TableHead>제목</TableHead>
                <TableHead className="w-24 text-right">교정</TableHead>
                <TableHead className="w-16 text-right">카드</TableHead>
                <TableHead className="w-44 text-right">퀴즈 처음 풀 때 맞힘</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.lectures.map((l) => (
                <TableRow key={l.id} className="h-8 hover:bg-transparent">
                  <TableCell className="font-mono text-xs text-muted-foreground">{l.no != null ? String(l.no).padStart(2, '0') : '–'}</TableCell>
                  <TableCell className="max-w-0 truncate" title={l.title}>
                    {l.title}
                  </TableCell>
                  <TableCell className="text-right text-xs text-muted-foreground">{l.slides > 0 ? <span className="font-mono">{`${l.corrected}/${l.slides}`}</span> : '슬라이드 없음'}</TableCell>
                  <TableCell className="text-right font-mono text-xs text-muted-foreground">{l.cards}</TableCell>
                  <TableCell className="text-right text-xs text-muted-foreground">
                    {l.questions === 0 ? (
                      '문항 없음'
                    ) : l.attempted === 0 ? (
                      '풀지 않음'
                    ) : (
                      <>
                        <span className="font-mono">
                          {l.correct}/{l.attempted}
                        </span>
                        {l.attempted < l.questions && (
                          <>
                            {' · '}
                            <span className="font-mono">{l.questions}</span>문항 중 일부
                          </>
                        )}
                      </>
                    )}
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
