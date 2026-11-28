// ② 강의 추가: 드롭 또는 파일 선택 → 역할 자동 분류(고칠 수 있음) → 과목/제목 → 시작
import { useEffect, useState } from 'react'
import { FileUp, X } from 'lucide-react'
import { open as pickFiles } from '@tauri-apps/plugin-dialog'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { errText, isTauri, postJson, type Classified, type Lecture, type Role } from '@/lib/api'
import { baseName, bytes, roleLabel } from '@/lib/format'

const MEDIA: Role[] = ['video', 'audio']
/** 지금 처리에 쓰는 역할. 나머지는 첨부 처리(11장)가 생기면 쓴다 */
const USED: Role[] = ['video', 'audio', 'slides', 'textbook']

type Props = {
  open: boolean
  subjects: string[]
  initial?: string[]
  onClose: () => void
  onStarted: (l: Lecture, job: number) => void
}

export function AddLecture({ open, subjects, initial, onClose, onStarted }: Props) {
  const [files, setFiles] = useState<Classified[]>([])
  const [subject, setSubject] = useState('')
  const [title, setTitle] = useState('')
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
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

  const media = files.filter((f) => MEDIA.includes(f.role))
  const audioOnly = media.length === 1 && media[0].role === 'audio'
  const hasSlides = files.some((f) => f.role === 'slides')
  const canStart = media.length === 1 && !busy

  const start = async () => {
    setBusy(true)
    try {
      const pdfs = files.filter((f) => f.role === 'slides' || f.role === 'textbook').map((f) => f.path)
      const r = await postJson<{ job: number; lecture: number; title: string }>('/jobs', {
        media: media[0].path,
        pdfs,
        subject: subject.trim() || null,
        title: title.trim() || null,
      })
      onStarted(
        {
          id: r.lecture,
          title: r.title,
          kind: media[0].role === 'video' ? 'video' : 'audio',
          status: 'processing',
          subject: subject.trim() || null,
          slides: 0,
          corrected: 0,
          duration_s: null,
          created_at: '',
          last_job: r.job,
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
          <DialogTitle>강의 추가</DialogTitle>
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
        {media.length > 1 && <p className="text-xs text-destructive">영상이나 녹음 파일은 하나만 넣어 주세요.</p>}
        {files.length > 0 && media.length === 0 && <p className="text-xs text-muted-foreground">영상이나 녹음 파일을 넣어 주세요.</p>}

        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">과목 (용어집)</span>
            <Input list="lecnote-subjects" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="예: 자료구조" />
            <datalist id="lecnote-subjects">
              {subjects.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">제목 (선택)</span>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={media[0] ? baseName(media[0].path).replace(/\.[^.]+$/, '') : '파일 이름'}
            />
          </label>
        </div>

        {error && <p className="text-xs text-destructive">{error}</p>}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            취소
          </Button>
          <Button disabled={!canStart} onClick={start}>
            처리 시작
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
