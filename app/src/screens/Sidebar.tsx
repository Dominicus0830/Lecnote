// 왼쪽 과목 목록: 과목 고르기, 새 과목 만들기(이름 입력 → Enter), 과목 없는 회차 묶음
import { useState } from 'react'
import { PanelLeftClose, Plus } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { errText, postJson, type Subject } from '@/lib/api'

export type Sel = number | 'none'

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

type Props = { subjects: Subject[]; unassigned: number; sel: Sel | null; onSelect: (s: Sel) => void; onCreated: (s: Subject) => void; /** 패널 접기 (아이콘 줄의 과목으로 다시 편다) */ onCollapse: () => void }

export function Sidebar({ subjects, unassigned, sel, onSelect, onCreated, onCollapse }: Props) {
  const [adding, setAdding] = useState(false)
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
        <button key={s.id} className={item(sel === s.id)} aria-current={sel === s.id ? 'page' : undefined} onClick={() => onSelect(s.id)}>
          <span className="min-w-0 flex-1 truncate">{s.name}</span>
          <span className="font-mono text-xs text-muted-foreground">{s.lectures}</span>
        </button>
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
    </nav>
  )
}
