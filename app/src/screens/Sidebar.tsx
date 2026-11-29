// 왼쪽 과목 목록: 과목 고르기, 새 과목 만들기(이름 입력 → Enter), 과목 삭제(줄에 마우스를 올리면), 과목 없는 회차 묶음. 과목 삭제 확인 창도 여기
import { useState } from 'react'
import { PanelLeftClose, Plus, Trash2 } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { del, errText, postJson, type Subject } from '@/lib/api'

export type Sel = number | 'none'

/** 과목 삭제 확인. 회차(녹음·슬라이드 정리본)는 "과목 없음"으로 남고, 과목에 딸린 학습 기록은 함께 지워진다 (DB ON DELETE CASCADE) */
export function DeleteSubjectDialog({ subject, open, onClose, onDeleted }: { subject: Subject; open: boolean; onClose: () => void; onDeleted: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{subject.name} 과목을 삭제할까요?</DialogTitle>
          <DialogDescription>
            {subject.lectures > 0 ? (
              <>
                회차 <span className="font-mono">{subject.lectures}</span>개(녹음·슬라이드 정리)는 지워지지 않고 "과목 없음"으로 옮겨집니다.
              </>
            ) : (
              '이 과목에는 회차가 없습니다.'
            )}{' '}
            학습 대화, 암기 카드{subject.cards > 0 && <> <span className="font-mono">{subject.cards}</span>장</>}과 복습 기록, 퀴즈, 노트·학습 자료, 시험, Canvas에서 가져온 항목은 함께 지워지며 되돌릴 수 없습니다.
          </DialogDescription>
        </DialogHeader>
        {error && <p className="text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            취소
          </Button>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() => {
              setBusy(true)
              del(`/subjects/${subject.id}`).then(
                () => {
                  setBusy(false)
                  onDeleted()
                },
                (e) => {
                  setBusy(false)
                  setError(errText(e))
                },
              )
            }}
          >
            과목 삭제
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** 과목 이름 입력 한 줄. Enter = 만들기, Esc = 취소. 사이드바(안내 한 줄)와 빈 화면(버튼)이 같이 쓴다 */
export function SubjectNameForm({
  onCreated,
  onCancel,
  autoFocus,
  withButton,
}: {
  onCreated: (s: Subject) => void
  onCancel?: () => void
  autoFocus?: boolean
  withButton?: boolean
}) {
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    if (!name.trim()) return onCancel?.()
    try {
      const r = await postJson<{ id: number; name: string }>('/subjects', { name })
      setName('')
      onCreated({ ...r, lectures: 0, cards: 0, due: 0, new_per_day: null, reviews_per_day: null, canvas_course: null, canvas_synced: null, created_at: '' })
    } catch (e) {
      setError(errText(e))
    }
  }
  const input = (
    <Input
      autoFocus={autoFocus}
      value={name}
      aria-label="새 과목 이름"
      placeholder="과목 이름"
      onChange={(e) => {
        setName(e.target.value)
        setError(null)
      }}
      onKeyDown={(e) => {
        // 한글 조합 중 Enter는 글자 확정용이라 무시
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter') submit()
        else if (e.key === 'Escape') onCancel?.()
      }}
      onBlur={() => !withButton && !name.trim() && onCancel?.()}
    />
  )
  return (
    <div className="flex flex-col gap-1">
      {withButton ? (
        <div className="flex gap-2">
          {input}
          <Button onClick={submit}>과목 만들기</Button>
        </div>
      ) : (
        <>
          {input}
          <p className="text-xs text-muted-foreground">
            <kbd>Enter</kbd> 만들기 · <kbd>Esc</kbd> 취소
          </p>
        </>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  )
}

type Props = { subjects: Subject[]; unassigned: number; sel: Sel | null; onSelect: (s: Sel) => void; onCreated: (s: Subject) => void; onDeleted: () => void; /** 패널 접기 (아이콘 줄의 과목으로 다시 편다) */ onCollapse: () => void }

export function Sidebar({ subjects, unassigned, sel, onSelect, onCreated, onDeleted, onCollapse }: Props) {
  const [adding, setAdding] = useState(false)
  const [deleting, setDeleting] = useState<Subject | null>(null)
  const item = (on: boolean) =>
    `flex h-7 w-full items-center gap-2 rounded-md px-2 text-left transition-colors ${on ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'}`

  return (
    <nav aria-label="과목" className="flex w-56 shrink-0 flex-col gap-1 border-r bg-surface p-3">
      <div className="flex h-7 items-center pl-2">
        <h2 className="flex-1 text-xs text-muted-foreground">과목</h2>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="과목 패널 접기" onClick={onCollapse}>
              <PanelLeftClose strokeWidth={1.75} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>과목 패널 접기 (왼쪽 "과목"으로 다시 열기)</TooltipContent>
        </Tooltip>
      </div>
      {subjects.map((s) => (
        <div key={s.id} className="group relative">
          <button className={item(sel === s.id)} aria-current={sel === s.id ? 'page' : undefined} onClick={() => onSelect(s.id)}>
            <span className="min-w-0 flex-1 truncate">{s.name}</span>
            <span className="font-mono text-xs text-muted-foreground group-focus-within:invisible group-hover:invisible">{s.lectures}</span>
          </button>
          {/* 회차 수 자리에 겹쳐, 마우스를 올리거나 키보드로 닿으면 보인다 */}
          <button
            aria-label={`${s.name} 과목 삭제`}
            title="과목 삭제"
            className="absolute top-0 right-0 flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:text-destructive focus-visible:opacity-100"
            onClick={() => setDeleting(s)}
          >
            <Trash2 className="size-3.5" strokeWidth={1.75} />
          </button>
        </div>
      ))}
      {unassigned > 0 && (
        <button className={item(sel === 'none')} aria-current={sel === 'none' ? 'page' : undefined} onClick={() => onSelect('none')}>
          <span className="flex-1">과목 없음</span>
          <span className="font-mono text-xs text-muted-foreground">{unassigned}</span>
        </button>
      )}
      {adding ? (
        <div className="pt-1">
          <SubjectNameForm
            autoFocus
            onCancel={() => setAdding(false)}
            onCreated={(s) => {
              setAdding(false)
              onCreated(s)
            }}
          />
        </div>
      ) : (
        <button className={item(false)} onClick={() => setAdding(true)}>
          <Plus className="size-4" strokeWidth={1.75} />
          과목 추가
        </button>
      )}
      {deleting && (
        <DeleteSubjectDialog
          key={deleting.id}
          subject={deleting}
          open
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            setDeleting(null)
            onDeleted()
          }}
        />
      )}
    </nav>
  )
}
