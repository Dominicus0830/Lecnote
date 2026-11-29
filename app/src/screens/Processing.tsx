// ③ 처리 중: 단계 목록(오디오 → 음성 인식 → 슬라이드 → 정렬) + 진행 바 + 경과/남은 시간 + 인식 문장 최근 5줄
// 시각은 daemon 이벤트의 t로 계산한다 → 화면을 나갔다 다시 들어와도(daemon이 이력을 다시 보냄) 그대로 복원된다.
import { useEffect, useReducer, useState } from 'react'
import { Check, Circle, LoaderCircle, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { errText, postJson, watchJob, type JobEvent, type Lecture } from '@/lib/api'
import { hms } from '@/lib/format'

type StageKey = 'audio' | 'stt' | 'slides' | 'align'
type Stage = { state: 'wait' | 'run' | 'done' | 'cached' | 'error'; pct: number; t0?: number; t1?: number; msg: string }
type S = {
  stages: Record<StageKey, Stage>
  lines: { id: number; t: number; text: string }[]
  done: boolean
  error: string | null
  seq: number
  start?: number
  end?: number
}

const LABEL: Record<StageKey, string> = { audio: '오디오', stt: '음성 인식', slides: '슬라이드', align: '정렬' }
const blank = (): Stage => ({ state: 'wait', pct: 0, msg: '' })
const init = (): S => ({ stages: { audio: blank(), stt: blank(), slides: blank(), align: blank() }, lines: [], done: false, error: null, seq: 0 })

/** daemon 단계 이름 → 화면 단계. PDF 매칭(match)과 발화 정렬(align)은 사용자에겐 "정렬" 하나 */
const keyOf = (s: JobEvent['stage']): StageKey | null => (s === 'match' ? 'align' : s === 'job' ? null : s)

function reduce(s0: S, e: JobEvent): S {
  // 이력 재전송과 실시간 이벤트가 겹치면 이미 본 seq는 건너뜀 (seq 0 = DB에서 복원한 최종 상태)
  if (e.seq !== 0 && e.seq <= s0.seq) return s0
  const s = { ...s0, seq: Math.max(s0.seq, e.seq), start: s0.start ?? (e.t || undefined) }
  const t = e.t || undefined
  if (e.stage === 'stt' && e.state === 'segment') {
    return { ...s, lines: [...s.lines, { id: e.seq, t: e.pct, text: e.msg }].slice(-5) }
  }
  if (e.stage === 'job') {
    const st = { ...s.stages }
    if (e.state === 'error') {
      for (const k of Object.keys(st) as StageKey[]) if (st[k].state === 'run') st[k] = { ...st[k], state: 'error', t1: t }
      return { ...s, stages: st, error: e.msg, end: t }
    }
    if (e.state === 'done') {
      for (const k of Object.keys(st) as StageKey[]) if (st[k].state !== 'cached') st[k] = { ...st[k], state: 'done', pct: 100, t1: st[k].t1 ?? t }
      return { ...s, stages: st, done: true, end: t }
    }
    return s
  }
  const k = keyOf(e.stage)
  if (!k) return s
  const cur = s.stages[k]
  // match가 끝나도 발화 정렬(align)이 남아 있으므로 "정렬"은 계속 진행 중
  const matchDone = e.stage === 'match' && e.state === 'done'
  const next: Stage =
    e.state === 'cached'
      ? { state: 'cached', pct: 100, msg: e.msg }
      : e.state === 'done' && !matchDone
        ? { ...cur, state: 'done', pct: 100, t1: t, msg: e.msg || cur.msg }
        : { ...cur, state: 'run', pct: e.state === 'progress' ? e.pct : cur.pct, t0: cur.t0 ?? t, msg: e.msg || cur.msg }
  return { ...s, stages: { ...s.stages, [k]: next } }
}

function Icon({ st }: { st: Stage['state'] }) {
  if (st === 'run') return <LoaderCircle className="size-4 shrink-0 text-primary motion-safe:animate-spin" strokeWidth={1.75} />
  if (st === 'done' || st === 'cached') return <Check className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
  if (st === 'error') return <X className="size-4 shrink-0 text-destructive" strokeWidth={1.75} />
  return <Circle className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
}

/** 문장 속 숫자만 mono (P4: 숫자는 항상 같은 모양) */
function Nums({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\d+)/).map((p, i) =>
        /^\d+$/.test(p) ? (
          <span key={i} className="font-mono text-xs">
            {p}
          </span>
        ) : (
          p
        ),
      )}
    </>
  )
}

type Props = { lecture: Lecture; job: number; onRetry: (job: number) => void; onRead: () => void }

export function Processing({ lecture, job, onRetry, onRead }: Props) {
  const [s, dispatch] = useReducer(reduce, undefined, init)
  const [now, setNow] = useState(() => Date.now())
  const [cancelling, setCancelling] = useState(false)
  const [cancelError, setCancelError] = useState<string | null>(null)
  // 음성 인식 중이면 whisper가 다음 확인 때 멈춘다. 끝나면 작업이 "취소했습니다." 에러로 와서 다시 시도 버튼이 보인다
  const cancel = () => {
    setCancelling(true)
    postJson(`/jobs/${job}/cancel`, {}).catch((e) => {
      setCancelling(false)
      setCancelError(`취소하지 못했습니다. ${errText(e)}`)
    })
  }

  useEffect(() => watchJob(job, dispatch), [job])
  // 진행 중인 단계의 경과 시간 표시용 1초 갱신
  useEffect(() => {
    if (s.done || s.error) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [s.done, s.error])

  const keys: StageKey[] = lecture.kind === 'video' ? ['audio', 'stt', 'slides', 'align'] : ['audio', 'stt', 'align']

  const timeText = (g: Stage) => {
    if (g.state === 'cached') return '이전 결과 사용'
    if (!g.t0) return ''
    const el = Math.max(0, ((g.t1 ?? now) - g.t0) / 1000)
    if (g.state === 'run' && g.pct > 2 && g.pct < 100) return `${hms(el)} · 남음 ${hms((el * (100 - g.pct)) / g.pct)}`
    return hms(el)
  }

  return (
    <div className="flex max-w-3xl flex-col gap-6 p-6">
      <div className="flex items-center gap-2">
        <h1 className="min-w-0 flex-1 truncate text-xl font-semibold">{lecture.title}</h1>
        {!s.done && !s.error && (
          <Button variant="outline" size="sm" disabled={cancelling} onClick={cancel}>
            {cancelling ? '취소하는 중' : '처리 취소'}
          </Button>
        )}
      </div>
      {cancelError && <p className="text-destructive">{cancelError}</p>}

      <ol className="flex flex-col">
        {keys.map((k) => {
          const g = s.stages[k]
          const current = g.state === 'run'
          const pct = g.state === 'wait' ? 0 : g.pct
          return (
            <li key={k} className="grid h-10 grid-cols-[16px_96px_1fr_160px] items-center gap-3 border-b last:border-b-0">
              <Icon st={g.state} />
              <span className={current ? 'text-foreground' : 'text-muted-foreground'}>{LABEL[k]}</span>
              <span
                role="progressbar"
                aria-label={`${LABEL[k]} 진행률`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(pct)}
                className="h-1 overflow-hidden rounded-xs bg-border"
              >
                <span
                  className={`block h-1 w-full origin-left transition-transform duration-200 ease-ln ${current ? 'bg-primary' : 'bg-muted-foreground'}`}
                  style={{ transform: `scaleX(${pct / 100})` }}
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
                (e) => dispatch({ job, stage: 'job', state: 'error', pct: 0, msg: errText(e), t: Date.now(), seq: 0 }),
              )
            }
          >
            다시 시도
          </Button>
        </div>
      )}

      {s.done && (
        <div className="flex items-center gap-3">
          <p className="flex-1 text-muted-foreground">
            처리가 끝났습니다. <Nums text={s.stages.align.msg} />
            {s.start && s.end ? (
              <>
                {' · 처리 '}
                <span className="font-mono text-xs">{hms((s.end - s.start) / 1000)}</span>
              </>
            ) : null}
          </p>
          <Button size="sm" onClick={onRead}>
            노트 열기
          </Button>
        </div>
      )}

      {s.lines.length > 0 && (
        <section className="flex flex-col gap-1">
          <h2 className="text-xs text-muted-foreground">인식된 문장</h2>
          <ul className="flex flex-col gap-1">
            {s.lines.map((l) => (
              <li key={l.id} className="flex gap-3 text-muted-foreground motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150">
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
