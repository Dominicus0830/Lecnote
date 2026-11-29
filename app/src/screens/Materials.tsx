// 과목 자료 메뉴: 직접 넣은 파일(주차학습에서 받은 강의노트 PDF 등) 목록·추가(고르기·끌어다 놓기)·삭제. Claude가 학습 대화에서 읽는다
import { useEffect, useState } from 'react'
import { FileUp, Trash2 } from 'lucide-react'
import { open as pickFiles } from '@tauri-apps/plugin-dialog'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { Button } from '@/components/ui/button'
import { del, errText, getJson, isTauri, postJson, type Material } from '@/lib/api'
import { bytes, day } from '@/lib/format'

const EXT = ['pdf', 'hwpx', 'hwp', 'docx', 'pptx', 'xlsx', 'txt', 'md']

export function Materials({ subjectId }: { subjectId: number }) {
  const [list, setList] = useState<Material[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  /** 삭제를 한 번 더 눌러 확인할 자료 */
  const [confirm, setConfirm] = useState<number | null>(null)

  const load = () => getJson<Material[]>(`/subjects/${subjectId}/materials`).then(setList, (e) => setError(errText(e)))
  useEffect(() => {
    load()
  }, [subjectId]) // eslint-disable-line react-hooks/exhaustive-deps

  const add = (paths: string[]) => {
    if (!paths.length) return
    setBusy(true)
    setError(null)
    postJson<Material[]>(`/subjects/${subjectId}/materials`, { paths })
      .then(load, (e) => setError(errText(e)))
      .finally(() => setBusy(false))
  }

  // 이 메뉴를 보는 동안 창에 파일을 놓으면 자료로 넣는다 (회차 추가 대신)
  useEffect(() => {
    if (!isTauri) return
    let un = () => {}
    getCurrentWebview()
      .onDragDropEvent((e) => {
        if (e.payload.type === 'over' || e.payload.type === 'enter') setDragging(true)
        else if (e.payload.type === 'leave') setDragging(false)
        else if (e.payload.type === 'drop') {
          setDragging(false)
          add(e.payload.paths)
        }
      })
      .then((u) => (un = u))
    return () => un()
  }, [subjectId]) // eslint-disable-line react-hooks/exhaustive-deps

  const ext = (p: string) => p.split('.').pop()?.toLowerCase() ?? ''

  return (
    <section className="flex flex-col gap-3">
      <div className="flex h-8 items-center border-b">
        <h2 className="flex-1 text-xs text-muted-foreground">
          자료 <span className="font-mono">{list?.length ?? ''}</span>
        </h2>
        <Button
          variant="ghost"
          size="sm"
          className="-mr-2 text-muted-foreground"
          disabled={busy || !isTauri}
          onClick={async () => {
            const p = await pickFiles({ multiple: true, filters: [{ name: '문서', extensions: EXT }] })
            if (p) add(Array.isArray(p) ? p : [p])
          }}
        >
          <FileUp strokeWidth={1.75} />
          파일 넣기
        </Button>
      </div>
      <p className={`rounded-md border border-dashed px-4 py-3 text-xs ${dragging ? 'border-primary text-foreground' : 'text-muted-foreground'}`}>
        {busy
          ? '넣는 중입니다.'
          : '주차학습에서 받은 강의노트 같은 파일을 끌어다 놓으세요. 학습 대화에서 Claude가 읽습니다(PDF·hwpx·docx·pptx·xlsx·txt, hwp는 못 읽음). 사본을 lecnote 데이터 폴더에 둡니다.'}
      </p>
      {error && <p className="text-xs text-destructive">{error}</p>}
      {list && list.length === 0 && <p className="text-muted-foreground">넣은 자료가 없습니다.</p>}
      <ul>
        {list?.map((m) => (
          <li key={m.id} className="flex h-10 items-center gap-3 border-b">
            <span className="w-10 shrink-0 font-mono text-xs text-muted-foreground">{ext(m.path)}</span>
            <span className="min-w-0 flex-1 truncate" title={m.title}>
              {m.title}
            </span>
            <span className="shrink-0 font-mono text-xs text-muted-foreground">{bytes(m.size)}</span>
            <span className="w-12 shrink-0 text-right font-mono text-xs text-muted-foreground">{day(m.added_at)}</span>
            {confirm === m.id ? (
              <Button
                size="sm"
                variant="destructive"
                onClick={() =>
                  del(`/materials/${m.id}`).then(
                    () => {
                      setConfirm(null)
                      load()
                    },
                    (e) => setError(errText(e)),
                  )
                }
              >
                삭제
              </Button>
            ) : (
              <button
                aria-label={`${m.title} 삭제`}
                title="삭제 (lecnote에 넣은 사본만, 원본 파일은 그대로)"
                className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-destructive"
                onClick={() => setConfirm(m.id)}
              >
                <Trash2 className="size-4" strokeWidth={1.75} />
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
