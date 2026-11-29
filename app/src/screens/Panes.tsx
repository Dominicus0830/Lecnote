// 옆 창: 본문 오른쪽에 대화·노트를 여는 열들. 한 열을 위아래 칸으로 나누고(경계를 끌어 높이 조절), 넘치면 칸 안에서 탭
import { Fragment, useRef, useState, type ReactNode } from 'react'
import { Columns2, Rows2, X } from 'lucide-react'
import type { Columns, PaneRef } from '@/lib/layout'

export type PaneEntry = PaneRef & { title: string; /** 마지막으로 본 순서 (칸 안 탭 중 앞에 보일 것) */ t: number }

type Props<P extends PaneEntry> = {
  cols: Columns<P>
  /** 아주 좁은 창: 본문 위에 겹쳐 연다 */
  overlay: boolean
  /** 열린 창 중 맨 앞 창 (위아래 나누기 버튼을 보일지) */
  first: string
  render: (p: P) => ReactNode
  onFocus: (key: string) => void
  onClose: (key: string) => void
  onToggleStack: (key: string) => void
}

const ib = 'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground'

export function Panes<P extends PaneEntry>({ cols, overlay, first, render, onFocus, onClose, onToggleStack }: Props<P>) {
  /** 칸 높이 비율: 칸 맨 위 창 key → flex-grow */
  const [grow, setGrow] = useState<Record<string, number>>({})
  const drag = useRef<{ a: HTMLElement; b: HTMLElement; ka: string; kb: string; y0: number; ha: number; total: number; sum: number } | null>(null)
  if (!cols.length) return null
  return (
    <div className={`flex min-h-0 shrink-0 bg-background ${overlay ? 'absolute inset-y-0 right-0 z-30 shadow-lg' : ''}`} aria-label="옆 창">
      {cols.map((groups, ci) => (
        <div key={groups[0][0].key} className={`flex min-h-0 flex-col border-l ${overlay ? 'w-[min(420px,100vw)]' : 'w-[400px]'}`} data-col={ci}>
          {groups.map((g, gi) => {
            const on = g.reduce((a, b) => (b.t > a.t ? b : a))
            const gk = g[0].key
            return (
              <Fragment key={gk}>
                {gi > 0 && (
                  <div
                    role="separator"
                    aria-orientation="horizontal"
                    title="끌어서 높이 조절"
                    className="h-[5px] shrink-0 cursor-row-resize bg-border bg-clip-content py-[2px] hover:bg-primary"
                    onPointerDown={(e) => {
                      const b = e.currentTarget.nextElementSibling as HTMLElement
                      const a = e.currentTarget.previousElementSibling as HTMLElement
                      const ka = groups[gi - 1][0].key
                      drag.current = { a, b, ka, kb: gk, y0: e.clientY, ha: a.offsetHeight, total: a.offsetHeight + b.offsetHeight, sum: (grow[ka] ?? 1) + (grow[gk] ?? 1) }
                      e.currentTarget.setPointerCapture(e.pointerId)
                    }}
                    onPointerMove={(e) => {
                      const d = drag.current
                      if (!d) return
                      const top = Math.min(d.total - 80, Math.max(80, d.ha + e.clientY - d.y0))
                      const ga = (d.sum * top) / d.total
                      d.a.style.flexGrow = String(ga)
                      d.b.style.flexGrow = String(d.sum - ga)
                    }}
                    onPointerUp={() => {
                      const d = drag.current
                      if (d) setGrow((m) => ({ ...m, [d.ka]: Number(d.a.style.flexGrow), [d.kb]: Number(d.b.style.flexGrow) }))
                      drag.current = null
                    }}
                  />
                )}
                <section className="flex min-h-[80px] flex-col" style={{ flex: `${grow[gk] ?? 1} 1 0` }} aria-label={on.title}>
                  <div className="flex h-9 shrink-0 items-center gap-1 border-b bg-surface pr-1 pl-2">
                    <div role="tablist" className="flex min-w-0 flex-1 gap-1 overflow-hidden">
                      {g.length === 1 ? (
                        <span className="truncate px-1 text-sm">{on.title}</span>
                      ) : (
                        g.map((p) => (
                          <div key={p.key} className={`flex h-7 max-w-44 min-w-0 items-center rounded-md text-xs ${p === on ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}>
                            <button role="tab" aria-selected={p === on} className="min-w-0 truncate pl-2" onClick={() => onFocus(p.key)}>
                              {p.title}
                            </button>
                            <button aria-label={`${p.title} 닫기`} className="flex size-5 shrink-0 items-center justify-center rounded hover:bg-border" onClick={() => onClose(p.key)}>
                              <X className="size-3" strokeWidth={1.75} />
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                    {on.key !== first && (
                      <button className={ib} aria-label={on.stack ? '옆 열로 떼기' : '위 창 아래로 붙이기'} title={on.stack ? '옆 열로 떼기' : '위아래로 나누기'} onClick={() => onToggleStack(on.key)}>
                        {on.stack ? <Columns2 className="size-4" strokeWidth={1.75} /> : <Rows2 className="size-4" strokeWidth={1.75} />}
                      </button>
                    )}
                    <button className={ib} aria-label={`${on.title} 창 닫기`} title="창 닫기" onClick={() => onClose(on.key)}>
                      <X className="size-4" strokeWidth={1.75} />
                    </button>
                  </div>
                  <div className="min-h-0 flex-1 overflow-auto">{render(on)}</div>
                </section>
              </Fragment>
            )
          })}
        </div>
      ))}
    </div>
  )
}
