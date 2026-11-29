// 과목의 Canvas 메뉴: 동기화, 공지·할 일(과제·퀴즈 마감)·파일(받기)·강의계획서, Claude로 시험 일정·범위 찾기 → 시험 대비에 등록
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { errText, getJson, postJson, type CanvasItem, type Chat, type Subject } from '@/lib/api'
import { bytes } from '@/lib/format'

const FIND_EXAMS =
  'Canvas 공지·강의계획서·과제를 get_canvas로 읽고 중간·기말·퀴즈 일정과 범위를 찾아줘. list_lectures로 범위 회차를 맞춰 add_exam으로 등록하고, 근거가 된 공지 제목을 짧게 알려줘. 이미 있는 시험은 다시 만들지 마.'

/** Canvas ISO(UTC) → 현지 "11.26 13:06" */
function local(iso: string | null) {
  if (!iso) return ''
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 시험·범위·휴강 같은 말이 든 공지는 눈에 띄게 (색 대신 굵기) */
export const IMPORTANT = /시험|범위|휴강|보강|중간|기말|퀴즈|quiz|exam|midterm|final/i

export function CanvasTab({ subject, onChanged, onOpenChat }: { subject: Subject; onChanged: () => void; onOpenChat: (id: number) => void }) {
  const [items, setItems] = useState<CanvasItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [syncMsg, setSyncMsg] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [finding, setFinding] = useState<number | null>(null)
  const [fileMsg, setFileMsg] = useState<Record<number, string>>({})

  const load = () =>
    getJson<CanvasItem[]>(`/subjects/${subject.id}/canvas/items`).then(
      (l) => {
        setItems(l)
        setError(null)
      },
      (e) => setError(`Canvas 항목을 불러오지 못했습니다. ${errText(e)}`),
    )
  useEffect(() => {
    load()
  }, [subject.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // 처음 연결한 과목은 바로 한 번 동기화
  useEffect(() => {
    if (!subject.canvas_synced) sync()
  }, [subject.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const sync = () => {
    if (syncing) return
    setSyncing(true)
    setSyncMsg(null)
    postJson<Record<string, { count?: number; error?: string }>>(`/subjects/${subject.id}/canvas/sync`, {})
      .then(
        (r) => {
          // file_menu(파일 메뉴, 학생에게 막힌 과목이 많다)·module(주차 항목 수)은 안내하지 않는다: 파일은 주차·과제 첨부에서도 모은다
          const name: Record<string, string> = { announcement: '공지', assignment: '과제·퀴즈', event: '일정', file: '파일', syllabus: '강의계획서' }
          setSyncMsg(
            Object.entries(r)
              .filter(([k]) => k in name)
              .map(([k, v]) => (v.error ? `${name[k]} 못 가져옴(${v.error})` : `${name[k]} ${v.count}`))
              .join(' · '),
          )
          load()
          onChanged()
        },
        (e) => setSyncMsg(`동기화하지 못했습니다. ${errText(e)}`),
      )
      .finally(() => setSyncing(false))
  }

  // 시험 찾기 대화가 끝나면 알림 (5초마다)
  useEffect(() => {
    if (finding == null) return
    const t = setInterval(
      () =>
        getJson<{ chat: Chat }>(`/chats/${finding}`).then((r) => {
          if (!r.chat.busy) setFinding(null)
        }, () => setFinding(null)),
      5000,
    )
    return () => clearInterval(t)
  }, [finding])
  const findExams = () => {
    postJson<{ id: number }>('/chats', { subject_id: subject.id })
      .then((c) => postJson(`/chats/${c.id}/messages`, { text: FIND_EXAMS }).then(() => setFinding(c.id)))
      .catch((e) => setError(`시작하지 못했습니다. ${errText(e)}`))
  }

  const download = (f: CanvasItem) => {
    setFileMsg((m) => ({ ...m, [f.canvas_id]: '받는 중입니다.' }))
    postJson<{ path: string }>(`/subjects/${subject.id}/canvas/files/${f.canvas_id}/download`, {}).then(
      () => {
        setFileMsg((m) => ({ ...m, [f.canvas_id]: '' }))
        load()
      },
      (e) => setFileMsg((m) => ({ ...m, [f.canvas_id]: errText(e) })),
    )
  }

  const of = (k: CanvasItem['kind']) => items?.filter((i) => i.kind === k) ?? []
  const now = Date.now()
  const upcoming = of('assignment').filter((a) => !a.due_at || new Date(a.due_at).getTime() >= now - 86_400_000)
  const syllabus = of('syllabus')[0]
  const toggle = (k: string) => setOpen(open === k ? null : k)

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="outline" disabled={syncing} onClick={sync}>
          {syncing ? '동기화하는 중입니다' : '동기화'}
        </Button>
        <Button size="sm" disabled={finding != null || !items?.length} onClick={findExams}>
          시험 일정·범위 찾기
        </Button>
        {finding != null ? (
          <span className="text-xs text-muted-foreground">
            Claude가 공지를 읽는 중입니다.{' '}
            <button className="underline underline-offset-4" onClick={() => onOpenChat(finding)}>
              대화 보기
            </button>
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">{subject.canvas_synced ? `마지막 동기화 ${subject.canvas_synced.slice(5, 16)}` : '아직 동기화하지 않았습니다.'}</span>
        )}
      </div>
      {syncMsg && <p className="-mt-3 text-xs text-muted-foreground">{syncMsg}</p>}
      {error && <p className="text-xs text-destructive">{error}</p>}
      {!items && !error && <p className="text-muted-foreground">불러오는 중입니다.</p>}

      <section>
        <h2 className="flex h-8 items-center border-b text-xs text-muted-foreground">
          할 일 · 마감 <span className="ml-1 font-mono">{upcoming.length}</span>
        </h2>
        {upcoming.length === 0 && <p className="py-3 text-muted-foreground">다가오는 과제·퀴즈가 없습니다.</p>}
        <ul>
          {upcoming.map((a) => (
            <li key={a.canvas_id} className="border-b">
              <button className="flex h-10 w-full items-center gap-3 text-left hover:bg-muted/60" aria-expanded={open === `a${a.canvas_id}`} onClick={() => toggle(`a${a.canvas_id}`)}>
                <span className="min-w-0 flex-1 truncate">{a.title}</span>
                <span className="shrink-0 font-mono text-xs text-muted-foreground">{a.due_at ? `마감 ${local(a.due_at)}` : '마감 없음'}</span>
              </button>
              {open === `a${a.canvas_id}` && <p className="pb-3 whitespace-pre-wrap text-muted-foreground">{a.body || '설명이 없습니다.'}</p>}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2 className="flex h-8 items-center border-b text-xs text-muted-foreground">
          공지 <span className="ml-1 font-mono">{of('announcement').length}</span>
        </h2>
        {items && of('announcement').length === 0 && <p className="py-3 text-muted-foreground">공지가 없습니다.</p>}
        <ul>
          {of('announcement').map((a) => (
            <li key={a.canvas_id} className="border-b">
              <button className="flex h-10 w-full items-center gap-3 text-left hover:bg-muted/60" aria-expanded={open === `n${a.canvas_id}`} onClick={() => toggle(`n${a.canvas_id}`)}>
                <span className={`min-w-0 flex-1 truncate ${IMPORTANT.test(a.title + a.body) ? 'font-semibold' : ''}`}>{a.title}</span>
                <span className="shrink-0 font-mono text-xs text-muted-foreground">{local(a.at)}</span>
              </button>
              {open === `n${a.canvas_id}` && <p className="max-w-[68ch] pb-3 whitespace-pre-wrap text-muted-foreground">{a.body}</p>}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2 className="flex h-8 items-center border-b text-xs text-muted-foreground">
          파일 <span className="ml-1 font-mono">{of('file').length}</span>
        </h2>
        {items && of('file').length === 0 && <p className="py-3 text-muted-foreground">파일이 없습니다. 파일 메뉴·주차의 Canvas 파일·과제 첨부를 모읍니다. 학교 학습 도구(주차학습) 안의 강의노트는 가져올 수 없습니다.</p>}
        <ul>
          {of('file').map((f) => (
            <li key={f.canvas_id} className="flex h-10 items-center gap-3 border-b">
              <span className="min-w-0 flex-1 truncate" title={f.body || undefined}>
                {f.title}
                {/* 어디서 왔는지: 주차 이름 또는 "과제 첨부: …" */}
                {f.body && <span className="ml-2 text-xs text-muted-foreground">{f.body}</span>}
              </span>
              <span className="shrink-0 font-mono text-xs text-muted-foreground">{f.size != null ? bytes(f.size) : ''}</span>
              <span className="shrink-0 font-mono text-xs text-muted-foreground">{local(f.at).slice(0, 5)}</span>
              {f.local_path ? (
                <span className="shrink-0 text-xs text-muted-foreground" title={f.local_path}>
                  받음
                </span>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => download(f)}>
                  받기
                </Button>
              )}
              {fileMsg[f.canvas_id] && <span className="shrink-0 text-xs text-muted-foreground">{fileMsg[f.canvas_id]}</span>}
            </li>
          ))}
        </ul>
        {of('file').some((f) => f.local_path) && <p className="pt-2 text-xs text-muted-foreground">받은 PDF는 회차 추가에서 슬라이드·교재로 고를 수 있습니다 (lecnote 데이터 폴더의 canvas 폴더).</p>}
      </section>

      {syllabus && (
        <section>
          <button className="flex h-8 w-full items-center border-b text-left text-xs text-muted-foreground" aria-expanded={open === 'syl'} onClick={() => toggle('syl')}>
            강의계획서 {open === 'syl' ? '접기' : '보기'}
          </button>
          {open === 'syl' && <p className="max-w-[68ch] py-3 whitespace-pre-wrap">{syllabus.body}</p>}
        </section>
      )}
    </div>
  )
}
