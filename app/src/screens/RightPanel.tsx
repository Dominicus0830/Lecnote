// 오른쪽 패널(Claude Desktop의 정보 칸): 화면마다 맞는 정보 + 맨 아래 진행 중인 작업(처리 취소, 답 멈추기, 끝난 작업)
import { useEffect, useState } from 'react'
import { ArrowUpToLine, ChevronDown, ChevronRight, ChevronUp, Columns2, Plus } from 'lucide-react'
import { errText, getJson, postJson, type Chat, type JobRow, type Lecture, type QueueRow, type Note, type Subject } from '@/lib/api'
import { when } from '@/lib/format'
import { Notices, Soon } from './Dashboard'
import type { Tab } from './Subject'

/** 패널이 보여 줄 화면 종류 */
export type PanelMode = { kind: 'overview' } | { kind: 'subject'; subject: Subject } | { kind: 'chat'; subject: Subject; chat: number } | { kind: 'reader'; subject: Subject | null; lecture: Lecture } | { kind: 'none' }

/** 옆 창으로 열 것 */
export type PaneTarget = { kind: 'chat'; id: number; title: string } | { kind: 'note'; id: number; title: string }

type Props = {
  mode: PanelMode
  subjects: Subject[]
  lectures: Lecture[]
  /** 지금 과목의 대화 (최근 먼저) */
  chats: Chat[] | null
  onOpen: (subject: number, tab?: Tab) => void
  onOpenChat: (id: number) => void
  onNewChat: () => void
  onBeside: (t: PaneTarget) => void
  onOpenLecture: (l: Lecture) => void
}

const RECENT = 5
/** 처리 단계 이름 (처리 중 화면과 같은 말) */
const STAGE: Record<string, string> = { audio: '오디오', stt: '음성 인식', slides: '슬라이드', match: 'PDF 맞추기', align: '정렬' }
const head = 'mb-1 flex h-7 items-center gap-1 text-sm font-medium'
const item = 'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-muted/60'

/** 줄 오른쪽의 "옆에 열기" (항상 보임: 호버에만 보이는 핵심 동작 금지, G22) */
function Beside({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button aria-label={`${label} 옆에 열기`} title="옆에 열기" className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" onClick={onClick}>
      <Columns2 className="size-4" strokeWidth={1.75} />
    </button>
  )
}

function ChatRows({ chats, current, onOpenChat, onBeside, limit }: { chats: Chat[]; current?: number; onOpenChat: (id: number) => void; onBeside: (t: PaneTarget) => void; limit?: number }) {
  return (
    <>
      {chats.slice(0, limit).map((c) => (
        <div key={c.id} className={`flex items-center rounded-md ${c.id === current ? 'bg-muted' : ''}`}>
          <button className={item} aria-current={c.id === current ? 'page' : undefined} onClick={() => onOpenChat(c.id)}>
            <span className="min-w-0 flex-1 truncate">{c.title || '새 대화'}</span>
            <span className="shrink-0 font-mono text-xs text-muted-foreground">{c.busy ? '답하는 중' : when(c.last_active_at)}</span>
          </button>
          {c.id !== current && <Beside label={c.title || '새 대화'} onClick={() => onBeside({ kind: 'chat', id: c.id, title: c.title || '새 대화' })} />}
        </div>
      ))}
    </>
  )
}

/** 회차 리더 옆: 이 회차의 노트(요약·개념도) */
function LectureNotes({ subjectId, lectureId, onBeside }: { subjectId: number; lectureId: number; onBeside: (t: PaneTarget) => void }) {
  const [notes, setNotes] = useState<Note[] | null>(null)
  useEffect(() => {
    getJson<Note[]>(`/notes?subject=${subjectId}`).then((l) => setNotes(l.filter((n) => n.lecture_id === lectureId)), () => setNotes([]))
  }, [subjectId, lectureId])
  if (!notes?.length) return null
  return (
    <section>
      <h3 className={head}>이 회차 노트</h3>
      {notes.map((n) => (
        <button key={n.id} className={item} onClick={() => onBeside({ kind: 'note', id: n.id, title: n.title })}>
          <span className="min-w-0 flex-1 truncate">{n.title}</span>
          <span className="shrink-0 text-xs text-muted-foreground">옆에 열기</span>
        </button>
      ))}
    </section>
  )
}

/** 맨 아래: 처리 중인 회차(전 과목, 취소), 답하는 중인 대화(지금 과목, 멈추기), 끝난 작업(완료·실패·취소, 펼치기) */
function Jobs({ lectures, chats, onOpenLecture, onOpenChat }: { lectures: Lecture[]; chats: Chat[] | null; onOpenLecture: (l: Lecture) => void; onOpenChat: (id: number) => void }) {
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<JobRow[]>([])
  const [showDone, setShowDone] = useState(false)
  const [queue, setQueue] = useState<QueueRow[]>([])
  const busy = (chats ?? []).filter((c) => c.busy)
  const loadQueue = () => getJson<QueueRow[]>('/jobs/queue').then(setQueue, () => {})
  // 회차 목록(상태)이 바뀌면 대기열도 다시, 대기열이 있으면 2초마다 진행률
  const busyLectures = lectures.filter((l) => l.status === 'processing' || l.status === 'new').length
  useEffect(() => {
    loadQueue()
  }, [busyLectures])
  useEffect(() => {
    if (!queue.length) return
    const t = setInterval(loadQueue, 2000)
    return () => clearInterval(t)
  }, [queue.length])
  // 대기열 길이가 바뀌면(끝났거나 새로 들어옴) 끝난 목록도 다시 읽는다
  useEffect(() => {
    getJson<JobRow[]>('/jobs/recent?limit=10').then(setDone, () => {})
  }, [queue.length])
  const act = (label: string, run: () => Promise<unknown>) => run().then(loadQueue, (e) => setError(`${label}하지 못했습니다. ${errText(e)}`))
  const small = 'flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30 disabled:hover:bg-transparent'
  let waiting = 0
  const failed = done.filter((j) => j.status === 'error').length
  const stopBtn = (label: string, run: () => Promise<unknown>) => (
    <button
      aria-label={label}
      title={label}
      className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
      onClick={() => act(label, run)}
    >
      <span className="block size-2 rounded-[1px] bg-current" />
    </button>
  )
  return (
    <section className="max-h-[50%] overflow-auto border-t px-4 pt-3 pb-4">
      <h3 className={head}>
        진행 중인 작업 <span className="ml-auto font-mono text-xs font-normal text-muted-foreground">{queue.length + busy.length}</span>
      </h3>
      {queue.length + busy.length === 0 && <p className="px-2 text-xs text-muted-foreground">진행 중인 작업이 없습니다.</p>}
      {/* 처리 대기열: GPU 작업은 하나씩, 위에서부터 */}
      {queue.map((q) => {
        const l = lectures.find((x) => x.id === q.lecture_id)
        const n = q.status === 'queued' ? ++waiting : 0
        const last = q.status === 'queued' && n === queue.filter((x) => x.status === 'queued').length
        return (
          <div key={`q${q.id}`} className="flex items-center">
            <button className={item} disabled={!l} onClick={() => l && onOpenLecture(l)}>
              <span className="min-w-0 flex-1 truncate">{q.title}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {q.status === 'running' ? (
                  <>
                    {STAGE[q.stage ?? ''] ?? '처리 중'}
                    {q.pct != null && q.pct > 0 && q.pct < 100 && <span className="font-mono"> {Math.floor(q.pct)}%</span>}
                  </>
                ) : (
                  <>
                    대기 <span className="font-mono">{n}</span>
                  </>
                )}
              </span>
            </button>
            {q.status === 'queued' && (
              <>
                <button className={small} aria-label={`${q.title} 맨 앞으로`} title="맨 앞으로" disabled={n === 1} onClick={() => act('순서를 바꾸', () => postJson(`/jobs/${q.id}/move`, { dir: 0 }))}>
                  <ArrowUpToLine className="size-3.5" strokeWidth={1.75} />
                </button>
                <button className={small} aria-label={`${q.title} 한 칸 앞으로`} title="한 칸 앞으로" disabled={n === 1} onClick={() => act('순서를 바꾸', () => postJson(`/jobs/${q.id}/move`, { dir: -1 }))}>
                  <ChevronUp className="size-3.5" strokeWidth={1.75} />
                </button>
                <button className={small} aria-label={`${q.title} 한 칸 뒤로`} title="한 칸 뒤로" disabled={last} onClick={() => act('순서를 바꾸', () => postJson(`/jobs/${q.id}/move`, { dir: 1 }))}>
                  <ChevronDown className="size-3.5" strokeWidth={1.75} />
                </button>
              </>
            )}
            {stopBtn('처리 취소', () => postJson(`/jobs/${q.id}/cancel`, {}))}
          </div>
        )
      })}
      {busy.map((c) => (
        <div key={`c${c.id}`} className="flex items-center">
          <button className={item} onClick={() => onOpenChat(c.id)}>
            <span className="min-w-0 flex-1 truncate">{c.title || '새 대화'}</span>
            <span className="shrink-0 text-xs text-muted-foreground">Claude 답하는 중</span>
          </button>
          {stopBtn('답 멈추기', () => postJson(`/chats/${c.id}/stop`, {}))}
        </div>
      ))}
      {done.length > 0 && (
        <button className={item + ' mt-1 text-xs text-muted-foreground'} aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>
          <ChevronRight className={`size-3.5 transition-transform ${showDone ? 'rotate-90' : ''}`} strokeWidth={1.75} />
          끝남 <span className="font-mono">{done.length}</span>개
          {failed > 0 && (
            <span className="text-destructive">
              {' '}
              · 실패 <span className="font-mono">{failed}</span>개
            </span>
          )}
        </button>
      )}
      {showDone &&
        done.map((j) => {
          const l = lectures.find((x) => x.id === j.lecture_id)
          return (
            <button key={j.id} className={item + ' text-xs'} disabled={!l} title={j.error ?? undefined} onClick={() => l && onOpenLecture(l)}>
              <span className="min-w-0 flex-1 truncate">{j.title}</span>
              <span className={`shrink-0 ${j.status === 'error' ? 'text-destructive' : 'text-muted-foreground'}`}>{j.status === 'done' ? '완료' : j.status === 'cancelled' ? '취소' : '실패'}</span>
            </button>
          )
        })}
      {error && <p className="px-2 pt-1 text-xs text-destructive">{error}</p>}
    </section>
  )
}

export function RightPanel({ mode, subjects, lectures, chats, onOpen, onOpenChat, onNewChat, onBeside, onOpenLecture }: Props) {
  const subjectChats = (all?: boolean, current?: number) =>
    chats && (
      <section>
        <h3 className={head}>
          {mode.kind === 'chat' ? '다른 대화' : '학습 대화'}
          <button aria-label="새 대화" title="새 대화" className="ml-auto flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" onClick={onNewChat}>
            <Plus className="size-4" strokeWidth={1.75} />
          </button>
        </h3>
        {chats.length === 0 && <p className="px-2 text-xs text-muted-foreground">대화가 없습니다.</p>}
        <ChatRows chats={chats} current={current} onOpenChat={onOpenChat} onBeside={onBeside} limit={all ? undefined : RECENT} />
        {!all && chats.length > RECENT && mode.kind !== 'overview' && mode.kind !== 'none' && mode.subject && (
          <button className={item + ' text-xs text-muted-foreground'} onClick={() => onOpen(mode.subject!.id, 'chats')}>
            모두 보기 <span className="font-mono">{chats.length}</span>
          </button>
        )}
      </section>
    )
  return (
    <div className="flex h-full w-[312px] flex-col bg-surface">
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-auto p-4">
        {mode.kind === 'overview' && (
          <>
            <Soon subjects={subjects} onOpen={onOpen} />
            <Notices subjects={subjects} onOpen={onOpen} />
          </>
        )}
        {mode.kind === 'subject' && subjectChats()}
        {mode.kind === 'chat' && subjectChats(false, mode.chat)}
        {mode.kind === 'reader' && mode.subject && (
          <>
            <LectureNotes subjectId={mode.subject.id} lectureId={mode.lecture.id} onBeside={onBeside} />
            {chats && (
              <section>
                <h3 className={head}>
                  이 회차 대화
                  <button aria-label="이 회차에 묻는 새 대화" title="새 대화" className="ml-auto flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" onClick={onNewChat}>
                    <Plus className="size-4" strokeWidth={1.75} />
                  </button>
                </h3>
                {chats.filter((c) => c.lecture_id === mode.lecture.id).length === 0 && <p className="px-2 text-xs text-muted-foreground">이 회차 대화가 없습니다.</p>}
                <ChatRows chats={chats.filter((c) => c.lecture_id === mode.lecture.id)} onOpenChat={onOpenChat} onBeside={onBeside} />
              </section>
            )}
          </>
        )}
      </div>
      <Jobs lectures={lectures} chats={chats} onOpenLecture={onOpenLecture} onOpenChat={onOpenChat} />
    </div>
  )
}
