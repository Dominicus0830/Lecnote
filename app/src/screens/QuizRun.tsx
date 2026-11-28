// 퀴즈 풀이 화면: 한 문항씩 풀고 바로 채점·해설. 객관식은 1~4(또는 ↑↓)로 고르고 Enter로 확인, 단답은 모범 답안을 보고 1/2로 스스로 채점. 채점 바꾸기, 끝나면 점수와 틀린 문항
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { errText, getJson, postJson, type Question } from '@/lib/api'
import { Md } from './Chat'
import type { QuizSource } from './Quizzes'

const AREA =
  'w-full resize-none rounded-lg border border-input bg-transparent px-3 py-2 text-read outline-none placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring dark:bg-input/30'

/** 결과 목록에 쓸 한 줄 제목: 코드 블록 밖 첫 줄, 마크다운 기호 제거 */
export function stemTitle(stem: string) {
  let code = false
  for (const line of stem.split('\n')) {
    if (line.trim().startsWith('```')) {
      code = !code
      continue
    }
    const t = line.replace(/[`*#>]/g, '').trim()
    if (!code && t) return t
  }
  return '코드 문항'
}

function Meta({ q }: { q: Question }) {
  return (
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
  )
}

/** 정답 + 해설 (풀이 중 확인 뒤, 결과 목록에서 펼칠 때) */
function Answer({ q }: { q: Question }) {
  return (
    <>
      <div className="flex flex-col gap-1">
        <p className="text-xs text-muted-foreground">{q.kind === 'mcq' ? '정답' : '모범 답안'}</p>
        <div className="text-read">
          <Md text={q.kind === 'mcq' ? `${q.answer}. ${q.choices[Number(q.answer) - 1] ?? ''}` : q.answer} />
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <p className="text-xs text-muted-foreground">해설</p>
        <div className="text-read">
          <Md text={q.explanation} />
        </div>
      </div>
    </>
  )
}

export function QuizRun({ source, subjectName, onBack }: { source: QuizSource; subjectName: string; onBack: () => void }) {
  const [qs, setQs] = useState<Question[] | null>(null)
  const [i, setI] = useState(0)
  /** 객관식에서 고른 번호(1부터) */
  const [picked, setPicked] = useState<number | null>(null)
  const [text, setText] = useState('')
  /** 답을 확인했는지 (정답·해설이 보임) */
  const [checked, setChecked] = useState(false)
  /** 이 문항 판정. 객관식은 확인 즉시, 단답은 스스로 채점한 뒤 */
  const [verdict, setVerdict] = useState<boolean | null>(null)
  /** 판정이 저장됐는지 (저장돼야 다음으로) */
  const [saved, setSaved] = useState(false)
  /** 문항 id → 맞음 여부 (이번 풀이) */
  const [results, setResults] = useState<Map<number, boolean>>(new Map())
  const [pending, setPending] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  /** 결과 목록에서 펼친 문항 */
  const [open, setOpen] = useState<number | null>(null)
  const nextBtn = useRef<HTMLButtonElement>(null)

  const load = () =>
    getJson<Question[]>(
      'quiz' in source
        ? `/quizzes/${source.quiz}`
        : 'exam' in source
          ? `/exams/${source.exam}/questions`
          : `/quizzes/wrong?subject=${source.wrong}${source.concept ? `&concept=${encodeURIComponent(source.concept)}` : ''}`,
    ).then(
      (l) => {
        setQs(l)
        setLoadError(null)
      },
      (e) => setLoadError(`문항을 불러오지 못했습니다. ${errText(e)}`),
    )
  useEffect(() => {
    load()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const q = qs?.[i]
  const done = qs != null && i >= qs.length
  const response = q?.kind === 'mcq' ? String(picked ?? '') : text

  // 저장되면 "다음 문제"로 포커스 (Enter = 다음)
  useEffect(() => {
    if (saved) nextBtn.current?.focus()
  }, [saved])

  /** 판정 저장. replace면 이 문항의 마지막 기록을 바꾼다 (채점 바꾸기) */
  const record = (correct: boolean, replace = false) => {
    if (!q || pending) return
    setVerdict(correct)
    setPending(true)
    postJson(`/questions/${q.id}/attempt`, { correct, response, replace })
      .then(
        () => {
          setResults((m) => new Map(m).set(q.id, correct))
          setSaved(true)
          setSaveError(null)
        },
        (e) => setSaveError(`풀이를 저장하지 못했습니다. ${errText(e)}`),
      )
      .finally(() => setPending(false))
  }

  const check = () => {
    if (!q || checked) return
    if (q.kind === 'mcq') {
      if (picked == null) return
      setChecked(true)
      record(String(picked) === q.answer)
    } else if (text.trim()) setChecked(true)
  }
  /** 단답 "모르겠음": 답을 보여 주고 틀림으로 기록 */
  const giveUp = () => {
    if (!q || checked) return
    setChecked(true)
    record(false)
  }
  const next = () => {
    if (!q || !saved) return
    setI(i + 1)
    setPicked(null)
    setText('')
    setChecked(false)
    setVerdict(null)
    setSaved(false)
    setSaveError(null)
  }
  /** 이번에 틀린 문항만 처음부터 다시 */
  const retryWrong = () => {
    if (!qs) return
    setQs(qs.filter((x) => results.get(x.id) === false))
    setResults(new Map())
    setOpen(null)
    setI(0)
    setPicked(null)
    setText('')
    setChecked(false)
    setVerdict(null)
    setSaved(false)
    setSaveError(null)
  }

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return
      const t = e.target as HTMLElement
      if (t instanceof HTMLTextAreaElement) return
      if (e.key === 'Escape') return onBack()
      if (!q) return
      // 선지가 아닌 버튼에 포커스가 있으면 Enter/Space는 그 버튼이 처리
      if (t instanceof HTMLButtonElement && (e.code === 'Space' || e.key === 'Enter')) return
      if (q.kind === 'mcq' && !checked) {
        const n = /^(Digit|Numpad)([1-9])$/.exec(e.code)
        if (n && Number(n[2]) <= q.choices.length) setPicked(Number(n[2]))
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          const d = e.key === 'ArrowDown' ? 1 : -1
          const p = picked == null ? (d === 1 ? 1 : q.choices.length) : ((picked - 1 + d + q.choices.length) % q.choices.length) + 1
          setPicked(p)
          document.getElementById(`choice-${p}`)?.focus()
        } else if (e.code === 'Space' && t.getAttribute('role') === 'radio') {
          e.preventDefault()
          setPicked(Number(t.dataset.no))
        } else if (e.key === 'Enter') check()
      } else if (q.kind === 'short' && checked && verdict == null) {
        if (/^(Digit|Numpad)1$/.test(e.code)) record(true)
        else if (/^(Digit|Numpad)2$/.test(e.code)) record(false)
      } else if (saved && e.key === 'Enter') next()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })

  const score = [...results.values()].filter(Boolean).length
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <Button variant="ghost" size="icon-sm" aria-label={`${subjectName} 과목으로 돌아가기`} onClick={onBack}>
          <ArrowLeft strokeWidth={1.75} />
        </Button>
        <span className="shrink-0 text-muted-foreground">{subjectName}</span>
        <h1 className="truncate text-lg font-semibold" title={source.title}>
          {source.title}
        </h1>
        {qs && !done && (
          <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">
            {i + 1} / {qs.length}
          </span>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center overflow-auto px-6 py-12" aria-live="polite">
        {loadError && (
          <p className="mb-4 flex items-center gap-3 text-xs text-destructive">
            {loadError}
            <Button variant="ghost" size="sm" onClick={load}>
              다시 불러오기
            </Button>
          </p>
        )}
        {!qs && !loadError && <p className="text-muted-foreground">불러오는 중입니다.</p>}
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
                    <li key={x.id} className="border-b">
                      <button
                        className="flex h-10 w-full items-center gap-3 text-left hover:bg-muted/60"
                        aria-expanded={open === x.id}
                        onClick={() => setOpen(open === x.id ? null : x.id)}
                      >
                        <span className="w-6 font-mono text-xs text-muted-foreground">{n + 1}</span>
                        <span className="min-w-0 flex-1 truncate">{stemTitle(x.stem)}</span>
                        {x.lecture_no != null && (
                          <span className="shrink-0 text-xs text-muted-foreground">
                            <span className="font-mono">{String(x.lecture_no).padStart(2, '0')}</span>회차
                            {x.slide_no != null && <span className="font-mono"> #{x.slide_no}</span>}
                          </span>
                        )}
                      </button>
                      {open === x.id && (
                        <div className="flex flex-col gap-4 pb-6 pl-9">
                          <div className="text-read">
                            <Md text={x.stem} />
                          </div>
                          <Answer q={x} />
                        </div>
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
          <div key={q.id} className="flex w-full max-w-2xl flex-col gap-6">
            <Meta q={q} />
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
                    // 선지 안에 코드 블록이 올 수 있어 button 대신 role=radio div (button 안에 블록 요소는 잘못된 구조)
                    <div
                      key={n}
                      id={`choice-${no}`}
                      data-no={no}
                      role="radio"
                      aria-labelledby={`choice-text-${no}`}
                      aria-checked={picked === no}
                      aria-disabled={checked}
                      tabIndex={checked ? -1 : (picked ?? 1) === no ? 0 : -1}
                      onClick={() => !checked && setPicked(no)}
                      className={`flex min-h-10 items-start gap-3 rounded-lg border px-3 py-2 text-read transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
                        isAnswer
                          ? 'border-foreground'
                          : wrongPick
                            ? 'border-destructive text-destructive'
                            : picked === no && !checked
                              ? 'border-foreground'
                              : checked
                                ? 'border-input text-muted-foreground'
                                : 'cursor-pointer border-input hover:border-muted-foreground'
                      }`}
                    >
                      <kbd className="mt-1 shrink-0">{no}</kbd>
                      <div id={`choice-text-${no}`} className="min-w-0 flex-1">
                        <Md text={c} />
                      </div>
                      {isAnswer && <Check className="mt-1 size-4 shrink-0" strokeWidth={1.75} aria-label="정답" />}
                      {wrongPick && <X className="mt-1 size-4 shrink-0" strokeWidth={1.75} aria-label="고른 답" />}
                    </div>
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
                {q.kind === 'short' && (
                  <Button variant="ghost" onClick={giveUp}>
                    모르겠음
                  </Button>
                )}
                <span className="text-xs text-muted-foreground">
                  {q.kind === 'mcq' ? (
                    <>
                      <kbd>1</kbd>~<kbd>{q.choices.length}</kbd> 고르기 · <kbd>Enter</kbd> 확인
                    </>
                  ) : (
                    <>
                      <kbd>Ctrl</kbd> <kbd>Enter</kbd> 확인
                    </>
                  )}
                </span>
              </div>
            ) : (
              <div className="flex flex-col gap-4 border-t pt-6">
                {verdict != null && (
                  <p className={`flex items-center gap-2 font-semibold ${verdict ? '' : 'text-destructive'}`}>
                    {verdict ? <Check className="size-4" strokeWidth={1.75} /> : <X className="size-4" strokeWidth={1.75} />}
                    {verdict ? '맞았습니다.' : q.kind === 'mcq' ? `틀렸습니다. 정답은 ${q.answer}번입니다.` : '틀린 것으로 기록합니다.'}
                  </p>
                )}
                {q.kind === 'short' && <Answer q={q} />}
                {q.kind === 'mcq' && (
                  <div className="flex flex-col gap-1">
                    <p className="text-xs text-muted-foreground">해설</p>
                    <div className="text-read">
                      <Md text={q.explanation} />
                    </div>
                  </div>
                )}

                {saveError && (
                  <p className="flex items-center gap-3 text-xs text-destructive">
                    {saveError}
                    {verdict != null && (
                      <Button variant="outline" size="sm" disabled={pending} onClick={() => record(verdict)}>
                        다시 저장
                      </Button>
                    )}
                  </p>
                )}

                {q.kind === 'short' && verdict == null ? (
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground">내 답이 맞았나요?</span>
                    <Button autoFocus variant="outline" disabled={pending} onClick={() => record(true)}>
                      <kbd>1</kbd> 맞았음
                    </Button>
                    <Button variant="outline" disabled={pending} onClick={() => record(false)}>
                      <kbd>2</kbd> 틀렸음
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-3">
                    <Button ref={nextBtn} disabled={pending || !saved} onClick={next}>
                      {i + 1 < qs!.length ? '다음 문제' : '결과 보기'}
                    </Button>
                    <span className="text-xs text-muted-foreground">
                      <kbd>Enter</kbd>
                    </span>
                    {saved && (
                      // Claude가 정답을 잘못 저장했거나 스스로 채점을 잘못 눌렀을 때 (마지막 기록을 바꾼다)
                      <Button variant="ghost" size="sm" className="ml-auto text-muted-foreground" disabled={pending} onClick={() => record(!verdict, true)}>
                        {verdict ? '틀린 것으로 바꾸기' : '맞은 것으로 바꾸기'}
                      </Button>
                    )}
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
