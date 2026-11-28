// ① 라이브러리: 강의 표 (제목/과목/형식/길이/상태/교정/날짜), 검색, 과목 필터, 강의 추가
import { useEffect, useMemo, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { errText, getJson, isTauri, type Lecture } from '@/lib/api'
import { day, hms } from '@/lib/format'
import { AddLecture } from './AddLecture'

const ALL = '__all__'

function Status({ l }: { l: Lecture }) {
  if (l.status === 'error') return <span className="text-destructive">실패</span>
  if (l.status === 'processing' || l.status === 'new') return <span className="text-foreground">처리 중</span>
  return <span className="text-muted-foreground">완료</span>
}

/** "30/42" + 48px 막대. 슬라이드가 없으면(음성 전용) 숫자만 */
function Progress({ done, total }: { done: number; total: number }) {
  if (total === 0) return <span className="text-subtle">–</span>
  return (
    <span className="inline-flex items-center justify-end gap-2">
      <span className="font-mono text-xs text-muted-foreground">
        {done}/{total}
      </span>
      <span className="h-1 w-12 rounded-sm bg-muted" aria-hidden>
        <span className="block h-1 rounded-sm bg-muted-foreground" style={{ width: `${(100 * done) / total}%` }} />
      </span>
    </span>
  )
}

export function Library({ onOpen }: { onOpen: (l: Lecture, job?: number) => void }) {
  const [list, setList] = useState<Lecture[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [subject, setSubject] = useState(ALL)
  const [adding, setAdding] = useState(false)
  const [dropped, setDropped] = useState<string[]>()
  const search = useRef<HTMLInputElement>(null)

  // 라이브러리에 파일을 놓으면 그 파일로 강의 추가 창을 연다 (빈 화면 안내 문구와 같은 동작)
  useEffect(() => {
    if (!isTauri || adding) return
    let un = () => {}
    getCurrentWebview()
      .onDragDropEvent((e) => {
        if (e.payload.type === 'drop') {
          setDropped(e.payload.paths)
          setAdding(true)
        }
      })
      .then((u) => (un = u))
    return () => un()
  }, [adding])

  const load = () => getJson<Lecture[]>('/lectures').then(setList, (e) => setError(errText(e)))
  useEffect(() => {
    load()
  }, [])

  // 처리 중인 강의가 있으면 3초마다 목록 갱신 (로컬 호출이라 부담 없음)
  const busy = list?.some((l) => l.status === 'processing' || l.status === 'new')
  useEffect(() => {
    if (!busy) return
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [busy])

  // "/" 검색 (P5)
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT') {
        e.preventDefault()
        search.current?.focus()
      } else if (e.ctrlKey && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        setAdding(true)
      }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [])

  const subjects = useMemo(() => [...new Set((list ?? []).map((l) => l.subject).filter((s): s is string => !!s))].sort(), [list])
  const rows = (list ?? []).filter(
    (l) =>
      (subject === ALL || l.subject === subject) &&
      (q === '' || l.title.toLowerCase().includes(q.toLowerCase()) || (l.subject ?? '').toLowerCase().includes(q.toLowerCase())),
  )

  return (
    <div className="flex flex-col gap-4 p-6">
      <div className="flex items-center gap-2">
        <Input ref={search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="제목·과목 검색 (/)" className="h-8 w-64" />
        {subjects.length > 0 && (
          <Select value={subject} onValueChange={setSubject}>
            <SelectTrigger size="sm" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>모든 과목</SelectItem>
              {subjects.map((s) => (
                <SelectItem key={s} value={s}>
                  {s}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Button className="ml-auto" onClick={() => setAdding(true)} title="강의 추가 (Ctrl+N)">
          <Plus strokeWidth={1.75} />
          강의 추가
        </Button>
      </div>

      {error && <p className="text-destructive">daemon에 연결하지 못했습니다. {error}</p>}
      {list && list.length === 0 && <p className="text-muted-foreground">강의가 없습니다. 영상이나 녹음 파일을 끌어다 놓으세요.</p>}
      {list && list.length > 0 && rows.length === 0 && <p className="text-muted-foreground">검색 결과가 없습니다.</p>}

      {rows.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>제목</TableHead>
              <TableHead className="w-40">과목</TableHead>
              <TableHead className="w-14">형식</TableHead>
              <TableHead className="w-20 text-right">길이</TableHead>
              <TableHead className="w-20">상태</TableHead>
              <TableHead className="w-28 text-right">교정</TableHead>
              <TableHead className="w-24 text-right">추가한 날</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((l) => (
              <TableRow
                key={l.id}
                tabIndex={0}
                className="h-8 cursor-default"
                onClick={() => onOpen(l, l.last_job ?? undefined)}
                onKeyDown={(e) => e.key === 'Enter' && onOpen(l, l.last_job ?? undefined)}
              >
                <TableCell className="max-w-0 truncate font-medium">{l.title}</TableCell>
                <TableCell className="truncate text-muted-foreground">{l.subject ?? '–'}</TableCell>
                <TableCell className="text-muted-foreground">{l.kind === 'video' ? '영상' : '음성'}</TableCell>
                <TableCell className="text-right font-mono text-xs text-muted-foreground">{hms(l.duration_s)}</TableCell>
                <TableCell>
                  <Status l={l} />
                </TableCell>
                <TableCell className="text-right">
                  <Progress done={l.corrected} total={l.slides} />
                </TableCell>
                <TableCell className="text-right font-mono text-xs text-muted-foreground">{day(l.created_at)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <AddLecture
        open={adding}
        subjects={subjects}
        initial={dropped}
        onClose={() => {
          setAdding(false)
          setDropped(undefined)
        }}
        onStarted={(l, job) => {
          setAdding(false)
          load()
          onOpen(l, job)
        }}
      />
    </div>
  )
}
