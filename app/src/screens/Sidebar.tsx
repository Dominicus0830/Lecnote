// 왼쪽 과목 목록: 과목 고르기, 새 과목 만들기(이름 입력 → Enter), 과목 없는 회차 묶음
import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { errText, postJson, type Subject } from '@/lib/api'

export type Sel = number | 'none'

/** 과목 이름 입력 한 줄. Enter = 만들기, Esc = 취소. 사이드바와 빈 화면이 같이 쓴다 */
export function SubjectNameForm({ onCreated, onCancel, autoFocus }: { onCreated: (s: Subject) => void; onCancel?: () => void; autoFocus?: boolean }) {
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    if (!name.trim()) return onCancel?.()
    try {
      const r = await postJson<{ id: number; name: string }>('/subjects', { name })
      setName('')
      onCreated({ ...r, lectures: 0, created_at: '' })
    } catch (e) {
      setError(errText(e))
    }
  }
  return (
    <div className="flex flex-col gap-1">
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
          if (e.key === 'Enter') submit()
          else if (e.key === 'Escape') onCancel?.()
        }}
        onBlur={() => !name.trim() && onCancel?.()}
      />
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  )
}

type Props = { subjects: Subject[]; unassigned: number; sel: Sel | null; onSelect: (s: Sel) => void; onCreated: (s: Subject) => void }

export function Sidebar({ subjects, unassigned, sel, onSelect, onCreated }: Props) {
  const [adding, setAdding] = useState(false)
  const item = (on: boolean) =>
    `flex h-8 w-full items-center gap-2 rounded-md px-2 text-left transition-colors ${on ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'}`

  return (
    <nav aria-label="과목" className="flex w-56 shrink-0 flex-col gap-0.5 border-r bg-surface p-2">
      <h2 className="px-2 pt-1 pb-1 text-xs text-muted-foreground">과목</h2>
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
        <div className="px-0.5 pt-1">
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
