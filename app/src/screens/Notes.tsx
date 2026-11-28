// 노트 탭(요약 노트·개념도 목록, 삭제) + 노트 화면(마크다운 본문, 개념도는 관계 라벨을 가렸다가 공개). 노트는 학습 대화에서 Claude가 만든다
import { useEffect, useState } from 'react'
import { ArrowLeft, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { del, errText, getJson, type Note } from '@/lib/api'
import { Md } from './Chat'

const KIND: Record<Note['kind'], string> = { summary: '요약', map: '개념도' }
const date = (t: number) => {
  const d = new Date(t * 1000)
  return `${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
}

export function Notes({ subjectId, onOpen }: { subjectId: number; onOpen: (id: number) => void }) {
  const [notes, setNotes] = useState<Note[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [target, setTarget] = useState<Note | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = () =>
    getJson<Note[]>(`/notes?subject=${subjectId}`).then(
      (n) => {
        setNotes(n)
        setError(null)
      },
      (e) => setError(`노트를 불러오지 못했습니다. ${errText(e)}`),
    )
  useEffect(() => {
    load()
  }, [subjectId]) // eslint-disable-line react-hooks/exhaustive-deps

  const remove = () => {
    if (!target || busy) return
    setBusy(true)
    del(`/notes/${target.id}`)
      .then(
        () => {
          setDeleting(false)
          setActionError(null)
          load()
        },
        (e) => {
          setDeleting(false)
          setActionError(`노트를 삭제하지 못했습니다. ${errText(e)}`)
        },
      )
      .finally(() => setBusy(false))
  }

  return (
    <div className="flex flex-col gap-2">
      <h2 className="flex h-8 items-center border-b text-xs text-muted-foreground">
        {notes && (
          <span>
            노트 <span className="font-mono">{notes.length}</span>개
          </span>
        )}
      </h2>
      {error && (
        <p className="flex items-center gap-3 py-3 text-destructive">
          {error}
          <Button variant="ghost" size="sm" onClick={load}>
            다시 불러오기
          </Button>
        </p>
      )}
      {actionError && <p className="py-2 text-xs text-destructive">{actionError}</p>}
      {!notes && !error && <p className="py-3 text-muted-foreground">불러오는 중입니다.</p>}
      {notes?.length === 0 && <p className="py-3 text-muted-foreground">노트가 없습니다. 학습 대화에서 "요약 노트"나 "개념도"를 써 보세요.</p>}
      {!!notes?.length && (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>제목</TableHead>
              <TableHead className="w-16">종류</TableHead>
              <TableHead className="w-14">회차</TableHead>
              <TableHead className="w-16 text-right">만든 날</TableHead>
              <TableHead className="w-24" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {notes.map((n) => (
              <TableRow key={n.id} className="h-8 cursor-default" onClick={() => onOpen(n.id)}>
                <TableCell className="max-w-0 truncate font-medium" title={n.title}>
                  {n.title}
                </TableCell>
                <TableCell className="text-muted-foreground">{KIND[n.kind]}</TableCell>
                <TableCell className="font-mono text-xs text-muted-foreground">{n.lecture_no != null ? String(n.lecture_no).padStart(2, '0') : '–'}</TableCell>
                <TableCell className="text-right font-mono text-xs text-muted-foreground">{date(n.created_at)}</TableCell>
                <TableCell className="text-right">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={(e) => {
                      e.stopPropagation()
                      onOpen(n.id)
                    }}
                  >
                    읽기
                  </Button>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="노트 삭제"
                        onClick={(e) => {
                          e.stopPropagation()
                          setTarget(n)
                          setDeleting(true)
                        }}
                      >
                        <Trash2 strokeWidth={1.75} />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>노트 삭제</TooltipContent>
                  </Tooltip>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <Dialog open={deleting} onOpenChange={setDeleting}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{target?.title} 노트를 삭제할까요?</DialogTitle>
            <DialogDescription>되돌릴 수 없습니다. 학습 대화에서 다시 만들 수 있습니다.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(false)}>
              취소
            </Button>
            <Button variant="destructive" disabled={busy} onClick={remove}>
              노트 삭제
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** 노트 화면. 개념도는 관계 라벨을 가린 채 열고(먼저 떠올려 보기), "관계 보기"로 공개 */
export function NoteView({ id, subjectName, onBack }: { id: number; subjectName: string; onBack: () => void }) {
  const [note, setNote] = useState<Note | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [hidden, setHidden] = useState(true)
  const load = () =>
    getJson<Note>(`/notes/${id}`).then(
      (n) => {
        setNote(n)
        setError(null)
      },
      (e) => setError(`노트를 불러오지 못했습니다. ${errText(e)}`),
    )
  useEffect(() => {
    load()
  }, [id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role=dialog]')) onBack()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onBack])

  const hasMap = note?.body.includes('```mermaid')
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <Button variant="ghost" size="icon-sm" aria-label={`${subjectName} 과목으로 돌아가기`} onClick={onBack}>
          <ArrowLeft strokeWidth={1.75} />
        </Button>
        <span className="shrink-0 text-muted-foreground">{subjectName}</span>
        <h1 className="truncate text-lg font-semibold" title={note?.title}>
          {note?.title}
        </h1>
        {hasMap && (
          <Button variant="outline" size="sm" className="ml-auto" aria-pressed={!hidden} onClick={() => setHidden(!hidden)}>
            {hidden ? '관계 보기' : '관계 가리기'}
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-6 py-8">
        {error && (
          <p className="flex items-center gap-3 text-destructive">
            {error}
            <Button variant="ghost" size="sm" onClick={load}>
              다시 불러오기
            </Button>
          </p>
        )}
        {!note && !error && <p className="text-muted-foreground">불러오는 중입니다.</p>}
        {note && (
          <article className={`mx-auto flex max-w-3xl flex-col gap-4 text-read ${hasMap && hidden ? 'hide-edge-labels' : ''}`}>
            <p className="text-xs text-muted-foreground">
              {KIND[note.kind]}
              {note.lecture_no != null && (
                <>
                  {' · '}
                  <span className="font-mono">{String(note.lecture_no).padStart(2, '0')}</span>회차
                </>
              )}
              {hasMap && hidden && ' · 화살표가 무슨 관계인지 먼저 떠올려 본 뒤 "관계 보기"를 누르세요.'}
            </p>
            <Md text={note.body} />
          </article>
        )}
      </div>
    </div>
  )
}
