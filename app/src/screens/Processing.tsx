// ③ 처리 중: 단계 목록(오디오 → 음성 인식 → 슬라이드 → 정렬) + 진행 바 + 경과/남은 시간 + 인식 문장 최근 5줄
import { useEffect, useReducer, useState } from 'react'
import { ArrowLeft, Check, Circle, LoaderCircle, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { errText, postJson, watchJob, type JobEvent, type Lecture } from '@/lib/api'
import { hms } from '@/lib/format'

type StageKey = 'audio' | 'stt' | 'slides' | 'align'
type Stage = { state: 'wait' | 'run' | 'done' | 'cached' | 'error'; pct: number; t0?: number; t1?: number; msg: string }
type S = { stages: Record<StageKey, Stage>; lines: { t: number; text: string }[]; done: boolean; error: string | null }

const LABEL: Record<StageKey, string> = { audio: '오디오', stt: '음성 인식', slides: '슬라이드', align: '정렬' }
const blank = (): Stage => ({ state: 'wait', pct: 0, msg: '' })
const init = (): S => ({ stages: { audio: blank(), stt: blank(), slides: blank(), align: blank() }, lines: [], done: false, error: null })

/** daemon 단계 이름 → 화면 단계. PDF 매칭(match)과 발화 정렬(align)은 사용자에겐 "정렬" 하나 */
const keyOf = (s: JobEvent['stage']): StageKey | null => (s === 'match' ? 'align' : s === 'job' ? null : s)

function reduce(s: S, e: JobEvent): S {
  const now = Date.now()
  if (e.stage === 'stt' && e.state === 'segment') return { ...s, lines: [...s.lines, { t: e.pct, text: e.msg }].slice(-5) }
  if (e.stage === 'job') {
    if (e.state === 'error') {
      const st = { ...s.stages }
      for (const k of Object.keys(st) as StageKey[]) if (st[k].state === 'run') st[k] = { ...st[k], state: 'error', t1: now }
      return { ...s, stages: st, error: e.msg }
    }
    if (e.state === 'done') {
      const st = { ...s.stages }
      for (const k of Object.keys(st) as StageKey[]) if (st[k].state !== 'cached') st[k] = { ...st[k], state: 'done', pct: 100, t1: st[k].t1 ?? now }
      return { ...s, stages: st, done: true }
    }
    return s
  }
  const k = keyOf(e.stage)
  if (!k) return s
  const cur = s.stages[k]
  const next: Stage =
    e.state === 'cached'
      ? { state: 'cached', pct: 100, msg: e.msg }
      : e.state === 'done'
        ? { ...cur, state: k === 'align' && e.stage === 'match' ? 'run' : 'done', pct: 100, t1: now, msg: e.msg || cur.msg }
        : { ...cur, state: 'run', pct: e.state === 'progress' ? e.pct : cur.pct, t0: cur.t0 ?? now, msg: e.msg || cur.msg }
  // 음성 인식 첫 이벤트가 오면 오디오 단계는 끝난 것 (오디오 done 이벤트를 놓쳤을 때)
  const stages = { ...s.stages, [k]: next }
  if (k === 'stt' && stages.audio.state === 'wait') stages.audio = { ...stages.audio, state: 'done', pct: 100 }
  return { ...s, stages }
}

function Icon({ st, current }: { st: Stage['state']; current: boolean }) {
  const c = `size-4 shrink-0 ${current ? 'text-primary' : 'text-muted-foreground'}`
  if (st === 'run') return <LoaderCircle className={`${c} motion-safe:animate-spin`} strokeWidth={1.75} />
  if (st === 'done' || st === 'cached') return <Check className={c} strokeWidth={1.75} />
  if (st === 'error') return <X className="size-4 shrink-0 text-destructive" strokeWidth={1.75} />
  return <Circle className={c} strokeWidth={1.75} />
}

type Props = { lecture: Lecture; job: number; onBack: () => void; onRetry: (job: number) => void }

export function Processing({ lecture, job, onBack, onRetry }: Props) {
  const [s, dispatch] = useReducer(reduce, undefined, init)
  const [, tick] = useState(0)

  useEffect(() => watchJob(job, dispatch), [job])
  // 경과 시간 표시용 1초 갱신 (진행 중일 때만)
  useEffect(() => {
    if (s.done || s.error) return
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [s.done, s.error])

  const keys: StageKey[] = lecture.kind === 'video' ? ['audio', 'stt', 'slides', 'align'] : ['audio', 'stt', 'align']
  const now = Date.now()

  const timeText = (g: Stage) => {
    if (g.state === 'cached') return '이전 결과 사용'
    if (!g.t0) return ''
    const el = ((g.t1 ?? now) - g.t0) / 1000
    if (g.state === 'run' && g.pct > 2 && g.pct < 100) return `${hms(el)} · 남음 ${hms((el * (100 - g.pct)) / g.pct)}`
    return hms(el)
  }

  return (
    <div className="flex max-w-3xl flex-col gap-6 p-6">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon-sm" aria-label="라이브러리로" onClick={onBack}>
          <ArrowLeft strokeWidth={1.75} />
        </Button>
        <h1 className="truncate text-xl font-semibold">{lecture.title}</h1>
      </div>

      <ol className="flex flex-col">
        {keys.map((k) => {
          const g = s.stages[k]
          const current = g.state === 'run'
          return (
            <li key={k} className="grid h-10 grid-cols-[16px_96px_1fr_160px] items-center gap-3 border-b last:border-b-0">
              <Icon st={g.state} current={current} />
              <span className={current ? 'text-foreground' : 'text-muted-foreground'}>{LABEL[k]}</span>
              <span className="h-1 rounded-sm bg-muted" aria-hidden>
                <span
                  className={`block h-1 rounded-sm transition-[width] duration-200 ${current ? 'bg-primary' : 'bg-muted-foreground'}`}
                  style={{ width: `${g.state === 'wait' ? 0 : g.state === 'run' && k !== 'stt' && g.pct === 0 ? 8 : g.pct}%` }}
                />
              </span>
              <span className="text-right font-mono text-xs text-muted-foreground">{timeText(g)}</span>
            </li>
          )
        })}
      </ol>

      {s.error && (
        <div className="flex items-start gap-3">
          <p className="flex-1 text-destructive">처리하지 못했습니다. {s.error}</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              postJson<{ job: number }>(`/jobs/${job}/retry`, {}).then(
                (r) => onRetry(r.job),
                (e) => dispatch({ job, stage: 'job', state: 'error', pct: 0, msg: errText(e) }),
              )
            }
          >
            다시 시도
          </Button>
        </div>
      )}
      {s.done && <p className="text-muted-foreground">{s.stages.align.msg || '처리가 끝났습니다.'}</p>}

      {s.lines.length > 0 && (
        <section className="flex flex-col gap-1">
          <h2 className="text-xs text-muted-foreground">인식된 문장</h2>
          <ul className="flex flex-col gap-1">
            {s.lines.map((l, i) => (
              <li key={`${l.t}-${i}`} className="flex gap-3 text-muted-foreground motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150">
                <span className="w-12 shrink-0 text-right font-mono text-xs leading-5">{hms(l.t)}</span>
                <span>{l.text}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
