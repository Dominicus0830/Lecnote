// ④ 노트 리더: 왼쪽 슬라이드 목록, 가운데 슬라이드 + 정리/교정본/원문/차이(정리본은 Claude가 만듦), 오른쪽 영상 + 요약. J/K, Space, D, / 단축키
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { errText, fileUrl, getJson, postJson, type Chat, type ReaderData, type ReaderSlide, type Utterance } from '@/lib/api'
import { correctedTokens, diffStats, diffWords, rawTokens, type Tok } from '@/lib/diff'
import { Md } from './Chat'
import { hms } from '@/lib/format'

type Mode = 'digest' | 'corrected' | 'raw' | 'diff'
const MODE_NAME: Record<Mode, string> = { digest: '정리', corrected: '교정본', raw: '원문', diff: '차이' }
const DIGEST_PROMPT = '이 회차를 슬라이드마다 정리본으로 만들어 save_digest로 저장해줘.'
const LOW_P = 0.5
const UNDERLINE = 'underline decoration-lowconf decoration-dotted decoration-[1.5px] underline-offset-[3px]'

/** 단어 하나. 저신뢰(원문 확률 < 0.5)거나 교정에서 확정 못 한 단어면 점선 밑줄 + 툴팁 */
function Word({ t }: { t: Tok }) {
  const low = t.p != null && t.p < LOW_P
  if (!low && !t.unsure) return <>{t.s}</>
  return (
    <Tooltip delayDuration={300}>
      <TooltipTrigger asChild>
        <span className={UNDERLINE}>{t.s}</span>
      </TooltipTrigger>
      <TooltipContent>
        {t.unsure ? '교정에서 확정하지 못한 단어' : '인식 확률 낮음'}
        {low && (
          <>
            {' · 확률 '}
            <span className="font-mono">{t.p!.toFixed(2)}</span>
          </>
        )}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * 문단 → 같은 발화끼리 묶은 문장 단위. 문장은 버튼처럼 동작 (클릭·Enter → 그 시점으로),
 * 지금 영상 시각의 문장은 배경 표시.
 */
function Note({ paras, utts, current, onSeek }: { paras: Tok[][]; utts: Utterance[]; current: number; onSeek: (s: number) => void }) {
  return paras.map((p, pi) => {
    const groups: Tok[][] = []
    for (const t of p) {
      const g = groups[groups.length - 1]
      if (g && g[0].utt === t.utt) g.push(t)
      else groups.push([t])
    }
    return (
      <p key={pi} className="mb-4">
        {groups.map((g, gi) => {
          const u = utts[g[0].utt]
          const seek = () => u && onSeek(u.start_ms / 1000)
          return (
            <span key={gi}>
              <span
                role="button"
                tabIndex={0}
                aria-label={u ? `${hms(u.start_ms / 1000)}로 이동` : undefined}
                className={`cursor-pointer rounded-sm transition-colors hover:bg-muted ${g[0].utt === current ? 'bg-accent-soft' : ''}`}
                onClick={seek}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    seek()
                  }
                }}
              >
                {g.map((t, i) => (
                  <span key={i}>
                    {i > 0 && ' '}
                    <Word t={t} />
                  </span>
                ))}
              </span>{' '}
            </span>
          )
        })}
      </p>
    )
  })
}

function Diff({ raw, corrected }: { raw: string; corrected: string }) {
  const parts = useMemo(() => diffWords(raw, corrected), [raw, corrected])
  const st = diffStats(parts)
  return (
    <>
      <p className="mb-4 text-xs text-muted-foreground">
        변경 <span className="font-mono">{st.changes}</span>
        {st.nums > 0 && (
          <>
            {' · '}
            <span className="text-diff-num-fg">
              숫자 <span className="font-mono">{st.nums}</span>
            </span>
          </>
        )}
      </p>
      <p>
        {parts.map((p, i) => {
          const num = p.num ? 'bg-diff-num-bg text-diff-num-fg' : ''
          const el =
            p.t === 'same' ? (
              p.s
            ) : p.t === 'del' ? (
              <del className={num || 'text-muted-foreground'}>{p.s}</del>
            ) : (
              <ins className={`no-underline ${num || 'bg-muted'}`}>{p.s}</ins>
            )
          return (
            <span key={i}>
              {el}{' '}
            </span>
          )
        })}
      </p>
    </>
  )
}

/** 슬라이드가 덮는 시각이면 true */
const covers = (s: ReaderSlide, t: number) => t >= s.start_s && t < s.end_s

type Props = { lecture: number; no: number | null; /** 정리본을 만들 대화의 과목 (없으면 못 만듦) */ subjectId: number | null; backLabel: string; onBack: () => void }

export function Reader({ lecture, no, subjectId, backLabel, onBack }: Props) {
  const [data, setData] = useState<ReaderData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [cur, setCur] = useState(0)
  const [mode, setMode] = useState<Mode>('digest')
  /** 정리본을 만드는 대화 id (끝날 때까지 5초마다 노트를 다시 읽음) */
  const [digesting, setDigesting] = useState<number | null>(null)
  const [digestError, setDigestError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [t, setT] = useState(0)
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLOListElement>(null)

  const load = () => {
    getJson<ReaderData>(`/lectures/${lecture}/reader`).then(setData, (e) => setError(errText(e)))
  }
  useEffect(load, [lecture]) // eslint-disable-line react-hooks/exhaustive-deps

  const slides = data?.slides ?? []
  const slide = slides[cur] as ReaderSlide | undefined
  const shown = slides
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => !q || (s.title + ' ' + (s.corrected?.text ?? s.raw)).toLowerCase().includes(q.toLowerCase()))
  // 정리본이 있으면 정리가 기본. 없는 보기는 고를 수 없다 (교정본이 없으면 원문만)
  const modes: Mode[] = [...(slide?.digest ? (['digest'] as Mode[]) : []), ...(slide?.corrected ? (['corrected', 'raw', 'diff'] as Mode[]) : (['raw'] as Mode[]))]
  const m: Mode = modes.includes(mode) ? mode : mode === 'digest' && slide?.corrected ? 'corrected' : modes[0]
  const digested = slides.filter((s) => s.digest).length

  // 정리본 만드는 중: 5초마다 노트를 다시 읽어 끝난 슬라이드부터 보여 주고, 대화가 끝나면 멈춘다
  useEffect(() => {
    if (digesting == null) return
    const t = setInterval(() => {
      load()
      getJson<{ chat: Chat }>(`/chats/${digesting}`).then(
        (r) => {
          if (!r.chat.busy) {
            setDigesting(null)
            load()
          }
        },
        (e) => {
          setDigesting(null)
          setDigestError(`정리 상태를 읽지 못했습니다. ${errText(e)}`)
        },
      )
    }, 5000)
    return () => clearInterval(t)
  }, [digesting]) // eslint-disable-line react-hooks/exhaustive-deps

  /** 이 회차 범위 학습 대화를 만들어 Claude에게 정리본을 맡긴다 (대화 목록에서 진행을 볼 수 있다) */
  const makeDigest = () => {
    if (subjectId == null || digesting != null) return
    setDigestError(null)
    postJson<{ id: number }>('/chats', { subject_id: subjectId, lecture_id: lecture })
      .then((c) => postJson(`/chats/${c.id}/messages`, { text: DIGEST_PROMPT }).then(() => setDigesting(c.id)))
      .catch((e) => setDigestError(`정리를 시작하지 못했습니다. ${errText(e)}`))
  }
  const paras = useMemo(
    () => (!slide ? [] : m === 'corrected' && slide.corrected ? correctedTokens(slide.utterances, slide.corrected.text) : [rawTokens(slide.utterances)]),
    [slide, m],
  )
  const unsure = slide?.corrected ? (slide.corrected.text.match(/\[\?/g) ?? []).length : 0

  const go = (i: number, seek = true) => {
    const k = Math.max(0, Math.min(slides.length - 1, i))
    setCur(k)
    body.current?.scrollTo({ top: 0 })
    listRef.current?.querySelector(`[data-i="${k}"]`)?.scrollIntoView({ block: 'nearest' })
    if (seek && media.current && slides[k] && !covers(slides[k], media.current.currentTime)) media.current.currentTime = slides[k].start_s
  }
  /** 검색 중이면 결과 안에서만 이전/다음 */
  const step = (d: 1 | -1) => {
    if (!q) return go(cur + d)
    const at = shown.findIndex((x) => x.i === cur)
    const next = shown[at < 0 ? 0 : Math.max(0, Math.min(shown.length - 1, at + d))]
    if (next) go(next.i)
  }
  const seek = (s: number) => {
    if (media.current) media.current.currentTime = s
  }

  // 재생하거나 영상 막대를 옮기면 그 시각의 슬라이드로
  const onTime = (e: React.SyntheticEvent<HTMLMediaElement>) => {
    const now = e.currentTarget.currentTime
    setT(now)
    if (!slide || covers(slide, now)) return
    const k = slides.findIndex((s) => covers(s, now))
    if (k >= 0) go(k, false)
  }

  // J/K 다음/이전, Space 재생, D 차이, / 검색. 입력칸과 버튼·영상 위에선 그 요소의 기본 동작을 둔다
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
      const el = e.target as HTMLElement
      if (el.closest('input, textarea')) return
      // 키 위치(code)로 판단: 한글 자판 상태에서도 J/K/D가 동작한다
      const key = e.code
      if (key === 'KeyJ') step(1)
      else if (key === 'KeyK') step(-1)
      else if (key === 'KeyD' && slide?.corrected) setMode((x) => (x === 'diff' ? 'corrected' : 'diff'))
      else if (key === 'Slash') search.current?.focus()
      else if (key === 'Space' && media.current && !el.closest('button, a, video, audio, [role=button]')) {
        if (media.current.paused) media.current.play()
        else media.current.pause()
      } else return
      e.preventDefault()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })

  if (error)
    return (
      <div className="flex items-center gap-3 p-6">
        <p className="text-destructive">노트를 불러오지 못했습니다. {error}</p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setError(null)
            load()
          }}
        >
          다시 시도
        </Button>
        <Button variant="ghost" size="sm" onClick={onBack}>
          돌아가기
        </Button>
      </div>
    )
  if (!data) return <p className="p-6 text-muted-foreground">노트를 불러오는 중입니다.</p>

  // 지금 영상 시각의 발화 (처음 열었을 때 0초는 표시 안 함)
  const currentUtt = t > 0 ? (slide?.utterances.findIndex((u) => t * 1000 >= u.start_ms && t * 1000 < u.end_ms) ?? -1) : -1

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <Button variant="ghost" size="icon-sm" aria-label={`${backLabel} 회차 목록으로`} onClick={onBack}>
          <ArrowLeft strokeWidth={1.75} />
        </Button>
        <span className="shrink-0 text-muted-foreground">
          {backLabel}
          {no != null && (
            <>
              {' · '}
              <span className="font-mono text-xs">{String(no).padStart(2, '0')}</span>회차
            </>
          )}
        </span>
        <h1 className="truncate text-lg font-semibold">{data.title}</h1>
        <div className="ml-auto flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
          {digesting != null ? (
            <span aria-live="polite">
              정리하는 중입니다. <span className="font-mono">{digested}</span>/<span className="font-mono">{slides.length}</span>장
            </span>
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="outline" size="sm" disabled={subjectId == null || slides.length === 0} onClick={makeDigest}>
                  {digested > 0 ? '정리본 다시 만들기' : '정리본 만들기'}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{subjectId == null ? '과목이 있는 회차만 정리할 수 있습니다' : 'Claude가 슬라이드마다 핵심을 불릿으로 정리합니다'}</TooltipContent>
            </Tooltip>
          )}
          {slides.length > 1 && (
            <span className="font-mono">
              {cur + 1}/{slides.length}
            </span>
          )}
        </div>
      </div>
      {digestError && <p className="shrink-0 border-b px-4 py-2 text-xs text-destructive">{digestError}</p>}

      {slides.length === 0 ? (
        <p className="p-6 text-muted-foreground">인식된 말소리가 없습니다.</p>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[220px_minmax(0,1fr)_320px]">
          <aside className="flex min-h-0 flex-col border-r">
            <div className="p-2">
              <Input
                ref={search}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'Enter' && shown[0]) {
                    go(shown[0].i)
                    e.currentTarget.blur()
                  } else if (e.key === 'Escape') {
                    setQ('')
                    e.currentTarget.blur()
                  }
                }}
                placeholder="노트 검색 (/)"
                aria-label="노트 검색"
              />
            </div>
            <ol ref={listRef} className="min-h-0 flex-1 overflow-auto px-2 pb-2">
              {shown.length === 0 && <li className="px-1 py-2 text-muted-foreground">검색 결과가 없습니다.</li>}
              {shown.map(({ s, i }) => (
                <li key={s.no} data-i={i} className="py-1">
                  <button
                    className={`flex w-full flex-col gap-1 rounded-md p-1 text-left ${i === cur ? 'bg-muted' : 'hover:bg-muted'}`}
                    aria-current={i === cur ? 'true' : undefined}
                    onClick={() => go(i)}
                  >
                    {s.image && (
                      <img
                        src={fileUrl(`/lectures/${lecture}/slides/${s.no}/image`)}
                        alt=""
                        loading="lazy"
                        className={`aspect-video w-full rounded-sm border object-cover ${i === cur ? 'ring-2 ring-primary' : ''}`}
                      />
                    )}
                    <span className="flex items-center gap-2 text-xs">
                      <span className="font-mono text-muted-foreground">{s.no}</span>
                      <span className="min-w-0 flex-1 truncate">{s.title || hms(s.start_s)}</span>
                      {s.corrected && (
                        <span className="size-2 shrink-0 rounded-full bg-muted-foreground">
                          <span className="sr-only">교정됨</span>
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </aside>

          <div ref={body} className="min-h-0 overflow-auto">
            {slide && (
              <article className="text-read mx-auto flex max-w-[68ch] flex-col gap-4 px-6 py-6">
                {slide.image && (
                  <img src={fileUrl(`/lectures/${lecture}/slides/${slide.no}/image`)} alt={`슬라이드 ${slide.no}`} className="w-full rounded-md border" />
                )}
                <div className="flex items-center gap-3 text-xs text-muted-foreground">
                  <button className="shrink-0 font-mono whitespace-nowrap hover:text-foreground" onClick={() => seek(slide.start_s)}>
                    {hms(slide.start_s)} – {hms(slide.end_s)}
                  </button>
                  {slide.page && (
                    <span className="flex min-w-0">
                      <span className="truncate">{slide.page.pdf}</span>
                      <span className="shrink-0 whitespace-nowrap">
                        {' · p.'}
                        <span className="font-mono">{slide.page.page}</span>
                      </span>
                    </span>
                  )}
                  {unsure > 0 && m === 'corrected' && (
                    <span className="shrink-0 whitespace-nowrap">
                      미확정 <span className="font-mono">{unsure}</span>
                    </span>
                  )}
                  {modes.length > 1 ? (
                    <div role="group" aria-label="보기" className="ml-auto flex h-7 shrink-0 rounded-md border p-0.5 whitespace-nowrap">
                      {modes.map((k) => {
                        const b = (
                          <button
                            key={k}
                            aria-pressed={m === k}
                            className={`h-full rounded-sm px-2 ${m === k ? 'bg-muted text-foreground' : 'hover:text-foreground'}`}
                            onClick={() => setMode(k)}
                          >
                            {MODE_NAME[k]}
                          </button>
                        )
                        return k === 'diff' ? (
                          <Tooltip key={k}>
                            <TooltipTrigger asChild>{b}</TooltipTrigger>
                            <TooltipContent>
                              <kbd className="border-background/30 text-background">D</kbd>
                            </TooltipContent>
                          </Tooltip>
                        ) : (
                          b
                        )
                      })}
                    </div>
                  ) : (
                    <span className="ml-auto shrink-0">교정 전</span>
                  )}
                </div>
                {slide.corrected?.title && <h2 className="text-lg font-semibold">{slide.corrected.title}</h2>}
                <div className="break-keep">
                  {m === 'digest' && slide.digest ? (
                    <Md text={slide.digest} />
                  ) : m === 'diff' && slide.corrected ? (
                    <Diff raw={slide.raw} corrected={slide.corrected.text} />
                  ) : paras.some((p) => p.length) ? (
                    <Note paras={paras} utts={slide.utterances} current={currentUtt} onSeek={seek} />
                  ) : (
                    <p className="text-muted-foreground">이 슬라이드 구간에는 말소리가 없습니다.</p>
                  )}
                </div>
              </article>
            )}
          </div>

          <aside className="flex min-h-0 flex-col gap-4 overflow-auto border-l p-4">
            {data.has_media ? (
              data.kind === 'video' ? (
                <video
                  ref={media}
                  src={fileUrl(`/lectures/${lecture}/media`)}
                  controls
                  preload="metadata"
                  className="aspect-video w-full rounded-md border bg-black"
                  onTimeUpdate={onTime}
                  onSeeked={onTime}
                />
              ) : (
                <audio ref={media} src={fileUrl(`/lectures/${lecture}/media`)} controls preload="metadata" className="w-full" onTimeUpdate={onTime} onSeeked={onTime} />
              )
            ) : (
              <p className="text-xs text-muted-foreground">원본 파일을 찾을 수 없어 재생할 수 없습니다.</p>
            )}
            {slide?.corrected?.summary && (
              <section className="flex flex-col gap-2">
                <h2 className="text-xs text-muted-foreground">요약</h2>
                <p className="break-keep">{slide.corrected.summary}</p>
              </section>
            )}
            {slide?.corrected?.notes && (
              <section className="flex flex-col gap-2">
                <h2 className="text-xs text-muted-foreground">교정 메모</h2>
                <p className="break-keep text-muted-foreground">{slide.corrected.notes}</p>
              </section>
            )}
            <p className="mt-auto text-xs text-muted-foreground">
              <kbd>J</kbd> <kbd>K</kbd> 슬라이드 · <kbd>Space</kbd> 재생 · <kbd>D</kbd> 차이 · <kbd>/</kbd> 검색 · 문장을 누르면 그 시점으로
            </p>
          </aside>
        </div>
      )}
    </div>
  )
}
