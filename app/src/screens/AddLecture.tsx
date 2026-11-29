// ② 회차 추가: 드롭 또는 파일 선택 → 역할 자동 분류(고칠 수 있음) → 제목 → 시작. 영상·녹음이 여럿이면 파일마다 회차로 대기열에. 과목은 연 화면의 과목
import { useEffect, useState } from 'react'
import { FileUp, X } from 'lucide-react'
import { open as pickFiles } from '@tauri-apps/plugin-dialog'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { errText, isTauri, postJson, type Classified, type Lecture, type Role } from '@/lib/api'
import { baseName, bytes, roleLabel } from '@/lib/format'

const MEDIA: Role[] = ['video', 'audio']
/** 빠른 처리(greedy) 켜 둠 (다음에 열어도 기억) */
const FAST = 'lecnote.fastStt'
/** 지금 처리에 쓰는 역할. 나머지는 첨부 처리(11장)가 생기면 쓴다 */
const USED: Role[] = ['video', 'audio', 'slides', 'textbook']

type Props = {
  open: boolean
  subject: string
  initial?: string[]
  onClose: () => void
  onStarted: (l: Lecture, job: number) => void
}

export function AddLecture({ open, subject, initial, onClose, onStarted }: Props) {
  const [files, setFiles] = useState<Classified[]>([])
  const [title, setTitle] = useState('')
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [fast, setFast] = useState(() => localStorage.getItem(FAST) === 'on')
  const [pasted, setPasted] = useState('')

  const add = async (paths: string[]) => {
    const fresh = paths.filter((p) => !files.some((f) => f.path === p))
    if (fresh.length === 0) return
    try {
      const c = await postJson<Classified[]>('/classify', { paths: fresh })
      const missing = c.filter((f) => !f.exists)
      setFiles((cur) => [...cur, ...c.filter((f) => f.exists)])
      setError(missing.length ? `파일을 찾을 수 없습니다. ${missing.map((f) => baseName(f.path)).join(', ')}` : null)
    } catch (e) {
      setError(errText(e))
    }
  }

  useEffect(() => {
    if (!open) {
      setFiles([])
      setTitle('')
      setError(null)
    } else if (initial?.length) add(initial)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Tauri: 창에 파일을 끌어다 놓으면 경로가 온다
  useEffect(() => {
    if (!open || !isTauri) return
    let un = () => {}
    getCurrentWebview()
      .onDragDropEvent((e) => {
        if (e.payload.type === 'enter' || e.payload.type === 'over') setDragging(true)
        else if (e.payload.type === 'leave') setDragging(false)
        else if (e.payload.type === 'drop') {
          setDragging(false)
          add(e.payload.paths)
        }
      })
      .then((u) => (un = u))
    return () => un()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, files])

  // 여러 개면 파일 이름 순(1주차, 2주차 …)으로 대기열에 넣는다
  const media = files.filter((f) => MEDIA.includes(f.role)).sort((a, b) => baseName(a.path).localeCompare(baseName(b.path), 'ko', { numeric: true }))
  const audioOnly = media.length === 1 && media[0].role === 'audio'
  const hasSlides = files.some((f) => f.role === 'slides')
  const pdfCount = files.filter((f) => f.role === 'slides' || f.role === 'textbook').length
  // 영상이 여럿일 때 PDF를 어느 회차에 붙일지 모르므로 막는다
  const many = media.length > 1
  const canStart = media.length > 0 && !(many && pdfCount > 0) && !busy

  const start = async () => {
    setBusy(true)
    try {
      const pdfs = files.filter((f) => f.role === 'slides' || f.role === 'textbook').map((f) => f.path)
      // 첫 파일의 처리 화면으로 가고, 나머지는 대기열(오른쪽 패널)에서 차례로 처리된다
      let r: { job: number; lecture: number; title: string } | null = null
      for (const m of media) {
        const one = await postJson<{ job: number; lecture: number; title: string }>('/jobs', {
          media: m.path,
          pdfs: many ? [] : pdfs,
          subject,
          title: many ? null : title.trim() || null,
          // 빠른 처리: 탐색 폭 1(greedy). 10분 실측 1시간 20.6분 → 12.2분, 틀린 글자 8.3% → 11.2% (context-notes 속도 연구)
          beam: fast ? 1 : 5,
        })
        r ??= one
      }
      if (!r) return
      onStarted(
        {
          id: r.lecture,
          title: r.title,
          kind: media[0].role === 'video' ? 'video' : 'audio',
          status: 'processing',
          subject,
          slides: 0,
          corrected: 0,
          duration_s: null,
          created_at: '',
          last_job: r.job,
          subject_id: null,
          no: null,
        },
        r.job,
      )
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>회차 추가</DialogTitle>
          <DialogDescription>{subject}</DialogDescription>
        </DialogHeader>

        <div
          className={`flex items-center gap-3 rounded-md border border-dashed px-4 py-6 text-muted-foreground transition-[border-color] duration-150 ${
            dragging ? 'border-primary' : 'border-input'
          }`}
        >
          <FileUp className="size-5 shrink-0" strokeWidth={1.75} />
          <span className="flex-1">영상이나 녹음 파일과 자료(선택)를 끌어다 놓으세요.</span>
          {isTauri && (
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                const p = await pickFiles({ multiple: true })
                if (p) add(Array.isArray(p) ? p : [p])
              }}
            >
              파일 선택
            </Button>
          )}
        </div>

        {/* 브라우저 미리보기(개발)에선 드롭으로 경로를 못 얻어서 경로 붙여넣기만 둔다 */}
        {!isTauri && import.meta.env.DEV && (
          <div className="flex gap-2">
            <Input value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder="파일 경로 (개발용)" />
            <Button
              variant="outline"
              onClick={() => {
                add(pasted.split(/[\n;]/).map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean))
                setPasted('')
              }}
            >
              경로 추가
            </Button>
          </div>
        )}

        {files.length > 0 && (
          <ul className="flex max-h-60 flex-col divide-y overflow-y-auto rounded-md border">
            {files.map((f, i) => (
              <li key={f.path} className="flex h-10 items-center gap-3 px-3">
                <span className="min-w-0 flex-1 truncate" title={f.path}>
                  {baseName(f.path)}
                </span>
                {!USED.includes(f.role) && <span className="text-xs text-muted-foreground">아직 처리하지 않음</span>}
                <span className="w-20 text-right font-mono text-xs text-muted-foreground">
                  {f.pages != null ? `${f.pages}쪽` : bytes(f.size)}
                </span>
                <Select
                  value={f.role}
                  onValueChange={(v) => setFiles((cur) => cur.map((x, j) => (j === i ? { ...x, role: v as Role } : x)))}
                >
                  <SelectTrigger size="sm" className="w-24">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(roleLabel) as Role[]).map((r) => (
                      <SelectItem key={r} value={r}>
                        {roleLabel[r]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`${baseName(f.path)} 빼기`}
                  onClick={() => {
                    setFiles((cur) => cur.filter((_, j) => j !== i))
                    setError(null)
                  }}
                >
                  <X strokeWidth={1.75} />
                </Button>
              </li>
            ))}
          </ul>
        )}

        {audioOnly && !hasSlides && (
          <p className="text-xs text-muted-foreground">화면 없음 · 슬라이드 PDF를 같이 넣으면 슬라이드별로 나뉩니다.</p>
        )}
        {many && pdfCount === 0 && (
          <p className="text-xs text-muted-foreground">
            영상·녹음 <span className="font-mono">{media.length}</span>개를 파일마다 회차로 만들어 이름 순서대로 처리합니다. 처리는 하나씩 차례로 진행됩니다.
          </p>
        )}
        {many && pdfCount > 0 && <p className="text-xs text-destructive">영상이 여러 개일 때는 슬라이드·교재 PDF를 함께 넣을 수 없습니다. PDF는 회차마다 따로 추가하세요.</p>}
        {files.length > 0 && media.length === 0 && <p className="text-xs text-muted-foreground">영상이나 녹음 파일을 넣어 주세요.</p>}

        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={fast}
            onChange={(e) => {
              setFast(e.target.checked)
              localStorage.setItem(FAST, e.target.checked ? 'on' : 'off')
            }}
            className="mt-0.5 size-4 accent-[var(--primary)]"
          />
          <span className="flex flex-col">
            <span>빠른 처리</span>
            <span className="text-xs text-muted-foreground">
              음성 인식이 약 40% 빨라집니다(1시간 강의 약 20분 → 12분). 대신 틀린 글자가 조금 늘고 전공 용어를 놓치는 일이 잦아집니다.
            </span>
          </span>
        </label>

        <label className={many ? 'hidden' : 'flex flex-col gap-1'}>
          <span className="text-xs text-muted-foreground">제목 (선택)</span>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={media[0] ? baseName(media[0].path).replace(/\.[^.]+$/, '') : '파일 이름'}
          />
        </label>

        {error && <p className="text-xs text-destructive">{error}</p>}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            취소
          </Button>
          <Button disabled={!canStart} onClick={start}>
            {many ? `${media.length}개 처리 시작` : '처리 시작'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
