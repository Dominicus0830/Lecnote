// 퀴즈 풀이 화면: 한 문항씩 풀고 바로 채점·해설. 객관식은 1~4로 고르고 Enter로 확인, 단답은 모범 답안을 보고 스스로 채점. 끝나면 점수와 틀린 문항
import { useEffect, useState } from 'react'
import { ArrowLeft, Check, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { errText, getJson, postJson, type Question } from '@/lib/api'
import { Md } from './Chat'
import type { QuizSource } from './Quizzes'

const AREA =
  'w-full resize-none rounded-lg border border-input bg-transparent px-3 py-2 text-read outline-none placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring dark:bg-input/30'

export function QuizRun({ source, subjectName, onBack }: { source: QuizSource; subjectName: string; onBack: () => void }) {
  const [qs, setQs] = useState<Question[] | null>(null)
  const [i, setI] = useState(0)
  /** 객관식에서 고른 번호(1부터) */
  const [picked, setPicked] = useState<number | null>(null)
  const [text, setText] = useState('')
  /** 답을 확인했는지 (해설이 보임) */
  const [checked, setChecked] = useState(false)
  /** 문항 id → 맞음 여부 (이번 풀이) */
  const [results, setResults] = useState<Map<number, boolean>>(new Map())
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = () =>
    getJson<Question[]>('quiz' in source ? `/quizzes/${source.quiz}` : `/quizzes/wrong?subject=${source.wrong}`).then(
      (l) => {
        setQs(l)
        setError(null)
      },
      (e) => setError(`문항을 불러오지 못했습니다. ${errText(e)}`),
    )
  useEffect(() => {
    load()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const q = qs?.[i]
  const done = qs != null && i >= qs.length

  /** 풀이 기록 저장. 실패하면 다음으로 넘어가지 않는다 */
  const record = (correct: boolean, response: string) => {
    if (!q || pending) return
    setPending(true)
    postJson(`/questions/${q.id}/attempt`, { correct, response })
      .then(
        () => {
          setResults((m) => new Map(m).set(q.id, correct))
          setError(null)
        },
        (e) => setError(`풀이를 저장하지 못했습니다. ${errText(e)}`),
      )
      .finally(() => setPending(false))
  }

  const check = () => {
    if (!q || checked) return
    if (q.kind === 'mcq') {
      if (picked == null) return
      setChecked(true)
      record(String(picked) === q.answer, String(picked))
    } else {
      if (!text.trim()) return
      setChecked(true)
    }
  }
  const next = () => {
    if (!q || !results.has(q.id)) return
    setI(i + 1)
    setPicked(null)
    setText('')
    setChecked(false)
  }
  /** 틀린 문항만 처음부터 다시 */
  const retryWrong = () => {
    if (!qs) return
    setQs(qs.filter((x) => results.get(x.id) === false))
    setResults(new Map())
    setI(0)
    setPicked(null)
    setText('')
    setChecked(false)
  }

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return
      const inText = e.target instanceof HTMLTextAreaElement
      if (e.key === 'Escape' && !inText) onBack()
      if (!q || inText) return
      if (e.target instanceof HTMLButtonElement && (e.code === 'Space' || e.key === 'Enter')) return
      if (q.kind === 'mcq' && !checked) {
        const n = /^(Digit|Numpad)([1-9])$/.exec(e.code)
        if (n && Number(n[2]) <= q.choices.length) setPicked(Number(n[2]))
        else if (e.key === 'Enter') check()
      } else if (checked && e.key === 'Enter') next()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })

  const score = [...results.values()].filter(Boolean).length
  const result = q ? results.get(q.id) : undefined
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <Button variant="ghost" size="icon-sm" aria-label={`${subjectName} 과목으로 돌아가기`} onClick={onBack}>
          <ArrowLeft strokeWidth={1.75} />
        </Button>
        <span className="shrink-0 text-muted-foreground">{subjectName}</span>
        <h1 className="truncate text-lg font-semibold">{source.title}</h1>
        {qs && !done && (
          <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">
            {i + 1} / {qs.length}
          </span>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center overflow-auto px-6 py-12" aria-live="polite">
        {error && (
          <p className="mb-4 flex items-center gap-3 text-xs text-destructive">
            {error}
            {!qs && (
              <Button variant="ghost" size="sm" onClick={load}>
                다시 불러오기
              </Button>
            )}
          </p>
        )}
        {!qs && !error && <p className="text-muted-foreground">불러오는 중입니다.</p>}
        {qs?.length === 0 && (
          <div className="flex flex-col items-center gap-3">
            <p className="text-muted-foreground">풀 문항이 없습니다.</p>
            <Button variant="outline" onClick={onBack}>
              돌아가기
            </Button>
          </div>
        )}

        {done && qs.length > 0 && (
          <div className="flex w-full max-w-2xl flex-col gap-6">
            <p className="text-lg font-semibold">
              <span className="font-mono">{qs.length}</span>문항 중 <span className="font-mono">{score}</span>개 맞았습니다.
            </p>
            {score < qs.length && (
              <ol className="flex flex-col border-t">
                {qs.map((x, n) =>
                  results.get(x.id) === false ? (
                    <li key={x.id} className="flex h-10 items-center gap-3 border-b">
                      <span className="w-6 font-mono text-xs text-muted-foreground">{n + 1}</span>
                      <span className="min-w-0 flex-1 truncate">{x.stem.split('\n')[0].replace(/[`*#]/g, '')}</span>
                      {x.lecture_no != null && (
                        <span className="shrink-0 text-xs text-muted-foreground">
                          <span className="font-mono">{String(x.lecture_no).padStart(2, '0')}</span>회차
                          {x.slide_no != null && <span className="font-mono"> #{x.slide_no}</span>}
                        </span>
                      )}
                    </li>
                  ) : null,
                )}
              </ol>
            )}
            <div className="flex gap-2">
              {score < qs.length && <Button onClick={retryWrong}>틀린 문항 다시 풀기</Button>}
              <Button variant="outline" onClick={onBack}>
                돌아가기
              </Button>
            </div>
          </div>
        )}

        {q && (
          <div className="flex w-full max-w-2xl flex-col gap-6">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span>{q.kind === 'mcq' ? '객관식' : '단답'}</span>
              {q.level && <span>{q.level}</span>}
              {q.lecture_no != null && (
                <span>
                  <span className="font-mono">{String(q.lecture_no).padStart(2, '0')}</span>회차
                  {q.slide_no != null && <span className="font-mono"> #{q.slide_no}</span>}
                </span>
              )}
            </div>
            <div className="text-read">
              <Md text={q.stem} />
            </div>

            {q.kind === 'mcq' ? (
              <div role="radiogroup" aria-label="선지" className="flex flex-col gap-2">
                {q.choices.map((c, n) => {
                  const no = n + 1
                  const isAnswer = checked && String(no) === q.answer
                  const wrongPick = checked && picked === no && !isAnswer
                  return (
                    <button
                      key={n}
                      role="radio"
                      aria-checked={picked === no}
                      disabled={checked}
                      onClick={() => setPicked(no)}
                      className={`flex min-h-10 items-start gap-3 rounded-lg border px-3 py-2 text-left transition-colors ${
                        isAnswer
                          ? 'border-foreground'
                          : wrongPick
                            ? 'border-destructive text-destructive'
                            : picked === no
                              ? 'border-foreground bg-muted'
                              : 'border-input enabled:hover:bg-muted/60'
                      } disabled:cursor-default`}
                    >
                      <kbd className="mt-0.5 shrink-0">{no}</kbd>
                      <span className="min-w-0 flex-1">
                        <Md text={c} />
                      </span>
                      {isAnswer && <Check className="mt-1 size-4 shrink-0" strokeWidth={1.75} aria-label="정답" />}
                      {wrongPick && <X className="mt-1 size-4 shrink-0" strokeWidth={1.75} aria-label="고른 답" />}
                    </button>
                  )
                })}
              </div>
            ) : (
              <textarea
                autoFocus
                rows={3}
                aria-label="답"
                placeholder="답을 적고 확인하세요"
                className={AREA}
                value={text}
                disabled={checked}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.ctrlKey && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    check()
                  }
                }}
              />
            )}

            {!checked ? (
              <div className="flex items-center gap-3">
                <Button disabled={q.kind === 'mcq' ? picked == null : !text.trim()} onClick={check}>
                  답 확인
                </Button>
                <span className="text-xs text-muted-foreground">
                  {q.kind === 'mcq' ? (
                    <>
                      <kbd>1</kbd>~<kbd>{q.choices.length}</kbd> 고르기 · <kbd>Enter</kbd>
                    </>
                  ) : (
                    <>
                      <kbd>Ctrl</kbd> <kbd>Enter</kbd>
                    </>
                  )}
                </span>
              </div>
            ) : (
              <div className="flex flex-col gap-4 border-t pt-6">
                {q.kind === 'mcq' ? (
                  <p className={`font-semibold ${result === false ? 'text-destructive' : ''}`}>{result === false ? `틀렸습니다. 정답은 ${q.answer}번입니다.` : result ? '맞았습니다.' : ''}</p>
                ) : (
                  <div className="flex flex-col gap-1">
                    <p className="text-xs text-muted-foreground">모범 답안</p>
                    <div className="text-read">
                      <Md text={q.answer} />
                    </div>
                  </div>
                )}
                <div className="text-read">
                  <Md text={q.explanation} />
                </div>
                {q.kind === 'short' && result === undefined ? (
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground">내 답이 맞았나요?</span>
                    <Button variant="outline" disabled={pending} onClick={() => record(true, text)}>
                      맞았음
                    </Button>
                    <Button variant="outline" disabled={pending} onClick={() => record(false, text)}>
                      틀렸음
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-3">
                    <Button autoFocus disabled={pending || result === undefined} onClick={next}>
                      {i + 1 < qs!.length ? '다음 문제' : '결과 보기'}
                    </Button>
                    <span className="text-xs text-muted-foreground">
                      <kbd>Enter</kbd>
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
