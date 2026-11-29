// ⑦ 학습 대화: 왼쪽 이 과목 대화 목록, 가운데 대화(문서처럼, 도구 호출은 한 줄), 오른쪽 범위·사용량. Claude Code headless를 daemon이 띄운다
import { Children, cloneElement, createContext, isValidElement, useContext, useEffect, useReducer, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Pencil, Plus, Trash2 } from 'lucide-react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkCjkFriendly from 'remark-cjk-friendly'
import { Mermaid } from '@/components/Mermaid'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { del, errText, getJson, patchJson, postJson, watchChat, type Chat as ChatT, type ChatEvent, type ChatMessage } from '@/lib/api'

type Line = ChatMessage & { pending?: boolean; toolId?: string }
type S = { lines: Line[]; draft: string; busy: boolean; tokens: { in: number; out: number } }
type A =
  | { t: 'load'; lines: Line[]; draft: string; busy: boolean; tokens: S['tokens'] }
  | { t: 'send'; text: string }
  | { t: 'ev'; e: ChatEvent }
  | { t: 'fail'; text: string }

let tmp = -1
const line = (role: Line['role'], text: string, extra: Partial<Line> = {}): Line => ({ id: tmp--, role, text, meta: null, created_at: '', ...extra })

function reduce(s: S, a: A): S {
  if (a.t === 'load') return { ...s, lines: a.lines, busy: a.busy, tokens: a.tokens, draft: a.draft }
  if (a.t === 'send') return { ...s, busy: true, lines: [...s.lines, line('user', a.text)] }
  if (a.t === 'fail') return { ...s, busy: false, lines: [...s.lines, line('error', a.text)] }
  const e = a.e
  switch (e.kind) {
    case 'text':
      return { ...s, busy: true, draft: s.draft + e.data.text }
    case 'message':
      return { ...s, draft: '', lines: [...s.lines, { ...line('assistant', e.data.text), id: e.data.id }] }
    case 'tool':
      return { ...s, draft: '', lines: [...s.lines, line('tool', '', { meta: { name: e.data.name, input: e.data.input, ok: true }, pending: true, toolId: e.data.id })] }
    case 'tool_done':
      return { ...s, lines: s.lines.map((l) => (l.toolId === e.data.id ? { ...l, pending: false, meta: l.meta && { ...l.meta, ok: e.data.ok } } : l)) }
    case 'done':
      return { ...s, busy: false, tokens: { in: s.tokens.in + e.data.tokens_in, out: s.tokens.out + e.data.tokens_out } }
    case 'error':
      return { ...s, busy: false, draft: '', lines: [...s.lines.map(closeTool), line('error', e.data.text)] }
    case 'stopped': {
      // 쓰던 답은 그대로 남기고(daemon도 저장), 중단은 오류가 아니라 회색 한 줄
      if (!e.data?.busy) return s
      const kept = s.draft.trim() ? [line('assistant', s.draft)] : []
      return { ...s, busy: false, draft: '', lines: [...s.lines.map(closeTool), ...kept, line('info', '중단함')] }
    }
  }
}
/** 끝나지 않은 도구 줄은 "중단"으로 닫는다 */
const closeTool = (l: Line): Line => (l.pending ? { ...l, pending: false, meta: l.meta && { ...l.meta, ok: false } } : l)

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

/** 빠른 명령: 입력칸에 덧붙인다 (바로 보내지 않음, PROMPT 10.5). 과목 범위면 회차별로 */
const quick = (lecture: boolean) =>
  [
    ...(lecture ? ([['노트 정리', '이 회차를 슬라이드마다 정리본으로 만들어 save_digest로 저장해줘.']] as const) : []),
    ['요약 노트', lecture ? '이 회차 요약 노트를 만들어 저장해줘.' : '이 과목 전체 요약 노트를 만들어 저장해줘. 회차를 넘나드는 개념 단위로.'],
    ['개념도', lecture ? '이 회차 개념도를 만들어 저장해줘.' : '이 과목 전체 개념도를 만들어 저장해줘.'],
    ['핵심 개념', '시험에 나올 만한 핵심 개념을 표로 정리해줘. 개념 | 설명 | 근거(회차·슬라이드).'],
    ['퀴즈 만들기', lecture ? '이 회차로 확인 퀴즈 5문항을 만들어 저장해줘.' : '이 과목 전체로 확인 퀴즈 8문항을 만들어 저장해줘.'],
    ['카드 만들기', lecture ? '이 회차 핵심을 암기 카드 10장으로 만들어 저장해줘.' : '이 과목 핵심을 암기 카드 15장으로 만들어 저장해줘.'],
  ] as const

/** 대화 id별 쓰던 입력 (다른 대화로 갔다 와도 남게) */
const drafts = new Map<number, string>()

/** Claude Code 설치 여부 (한 번 확인해 두고, "다시 확인"으로 비운다) */
let claudeStatus: Promise<{ installed: boolean }> | null = null

/** 아이콘 버튼 + 이름 툴팁 */
function Icon({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClick}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

type Props = {
  chat: number
  subjectName: string
  /** null = 아직 불러오는 중 */
  chats: ChatT[] | null
  onOpen: (id: number) => void
  onNew: () => void
  onBack: () => void
  /** 대화 목록(제목·시각·실행 점) 다시 읽기 */
  onChanged: () => void
  onDeleted: () => void
  /** 앱 셸·옆 창 안: 왼쪽 대화 목록과 오른쪽 정보 칸을 빼고(목록은 앱 오른쪽 패널), 범위·사용량은 머리 줄에 */
  compact?: boolean
  /** 옆 창: 빠른 요청 버튼을 빼고 입력칸을 낮춰 메시지 자리를 넓힌다 */
  narrow?: boolean
}

export function Chat({ chat, subjectName, chats, onOpen, onNew, onBack, onChanged, onDeleted, compact, narrow }: Props) {
  const [s, dispatch] = useReducer(reduce, { lines: [], draft: '', busy: false, tokens: { in: 0, out: 0 } })
  const [text, setTextRaw] = useState(() => drafts.get(chat) ?? '')
  const [error, setError] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [installed, setInstalled] = useState(true)
  const scroller = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const input = useRef<HTMLTextAreaElement>(null)
  const cancelRename = useRef(false)
  const info = chats?.find((c) => c.id === chat)

  const setText = (v: string | ((t: string) => string)) =>
    setTextRaw((t) => {
      const n = typeof v === 'function' ? v(t) : v
      drafts.set(chat, n)
      return n
    })

  const load = () =>
    getJson<{ chat: ChatT; messages: ChatMessage[]; draft: string }>(`/chats/${chat}`).then(
      (r) => {
        setLoadFailed(false)
        dispatch({ t: 'load', lines: r.messages, draft: r.draft, busy: r.chat.busy, tokens: { in: r.chat.tokens_in, out: r.chat.tokens_out } })
      },
      (e) => {
        setLoadFailed(true)
        setError(`대화를 불러오지 못했습니다. ${errText(e)}`)
      },
    )

  useEffect(() => {
    load()
    return watchChat(chat, (e) => {
      dispatch({ t: 'ev', e })
      if (e.kind !== 'text' && e.kind !== 'tool' && e.kind !== 'tool_done') onChanged()
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat])

  const checkClaude = () => {
    claudeStatus ??= getJson<{ installed: boolean }>('/claude/status')
    claudeStatus.then((r) => setInstalled(r.installed), () => {})
  }
  useEffect(checkClaude, [])

  // 바닥 근처를 보고 있을 때만 새 글을 따라 내려간다 (위를 읽는 중이면 그대로)
  useEffect(() => {
    if (atBottom.current) scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
  }, [s.lines.length, s.draft, s.busy])

  const rename = async () => {
    setRenaming(false)
    if (cancelRename.current) return
    if (!name.trim() || name.trim() === info?.title) return
    try {
      await patchJson(`/chats/${chat}`, { title: name })
      setError(null)
      onChanged()
    } catch (e) {
      setError(`이름을 바꾸지 못했습니다. ${errText(e)}`)
    }
  }

  const send = async (t = text) => {
    const v = t.trim()
    if (!v || s.busy) return
    setText('')
    atBottom.current = true
    dispatch({ t: 'send', text: v })
    input.current?.focus()
    try {
      await postJson(`/chats/${chat}/messages`, { text: v })
      onChanged()
    } catch (e) {
      dispatch({ t: 'fail', text: errText(e) })
    }
  }
  const stop = () => postJson(`/chats/${chat}/stop`, {}).catch((e) => setError(`중단하지 못했습니다. ${errText(e)}`))
  const lastUser = [...s.lines].reverse().find((l) => l.role === 'user')
  const scope = info?.lecture_title ?? `${subjectName} 전체`

  // 같은 쪽이 이어 말하면 이름표는 한 번 (도구 줄은 Claude 쪽)
  const who = (l: Line) => (l.role === 'user' ? '나' : l.role === 'assistant' || l.role === 'tool' ? 'Claude' : null)

  return (
    <div className={`grid h-full ${compact ? 'grid-cols-[minmax(0,1fr)]' : 'grid-cols-[220px_minmax(0,1fr)_240px]'}`}>
      {!compact && <aside className="flex min-h-0 flex-col border-r bg-surface">
        <div className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
          <Icon label={`${subjectName}(으)로 돌아가기`} onClick={onBack}>
            <ArrowLeft strokeWidth={1.75} />
          </Icon>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{subjectName}</span>
          <Icon label="새 대화" onClick={onNew}>
            <Plus strokeWidth={1.75} />
          </Icon>
        </div>
        <ChatList chats={chats} current={chat} onOpen={onOpen} />
      </aside>}

      <section className="flex min-h-0 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-1 border-b px-6">
          {renaming ? (
            <Input
              autoFocus
              aria-label="대화 이름"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Enter') rename()
                else if (e.key === 'Escape') {
                  cancelRename.current = true
                  setRenaming(false)
                }
              }}
              onBlur={rename}
              className="h-8 w-80"
            />
          ) : (
            <h1 className="truncate font-semibold">{info?.title || '새 대화'}</h1>
          )}
          {!renaming && (
            <Icon
              label="이름 바꾸기"
              onClick={() => {
                cancelRename.current = false
                setName(info?.title ?? '')
                setRenaming(true)
              }}
            >
              <Pencil strokeWidth={1.75} />
            </Icon>
          )}
          <Icon label="대화 삭제" onClick={() => setDeleting(true)}>
            <Trash2 strokeWidth={1.75} />
          </Icon>
          {compact && (
            <span className="ml-auto min-w-0 truncate pl-2 text-xs text-muted-foreground" title="누적 사용량 (캐시 포함)">
              {scope}
              {info?.web && ' · 웹 검색 허용'} · 입력 <span className="font-mono">{k(s.tokens.in)}</span> · 출력 <span className="font-mono">{k(s.tokens.out)}</span>
            </span>
          )}
        </div>
        {(error || !installed) && (
          <div className="flex shrink-0 items-center gap-3 border-b px-6 py-2 text-xs text-destructive">
            <span className="flex-1">
              {error ?? (
                <>
                  Claude Code를 찾을 수 없습니다. 설치한 뒤 터미널에서 <code className="font-mono">claude</code>를 한 번 실행해 로그인하세요.
                </>
              )}
            </span>
            {loadFailed ? (
              <Button variant="outline" size="sm" onClick={load}>
                다시 불러오기
              </Button>
            ) : !installed && !error ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  claudeStatus = null
                  checkClaude()
                }}
              >
                다시 확인
              </Button>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => setError(null)}>
                닫기
              </Button>
            )}
          </div>
        )}

        <div
          ref={scroller}
          className="min-h-0 flex-1 overflow-auto"
          onScroll={(e) => {
            const el = e.currentTarget
            atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
          }}
        >
          <div className="text-read mx-auto flex max-w-[68ch] flex-col px-6 py-6">
            {s.lines.length === 0 && !s.busy && !loadFailed && (
              <p className="text-muted-foreground">{scope}에 대해 묻거나, 아래 빠른 명령으로 시작하세요.</p>
            )}
            {s.lines.map((l, i) => {
              const w = who(l)
              const first = w != null && (i === 0 || who(s.lines[i - 1]) !== w)
              return (
                <div key={l.id} className={first ? 'mt-6 flex flex-col gap-2 first:mt-0' : 'mt-2 flex flex-col gap-2'}>
                  {first && <span className="text-xs text-muted-foreground">{w}</span>}
                  {l.role === 'tool' ? (
                    <p className="truncate font-mono text-xs text-muted-foreground" title={`${l.meta?.name} ${l.meta?.input}`}>
                      {l.meta?.name} {l.meta?.input} · {l.pending ? '실행 중' : l.meta?.ok ? '완료' : <span className="text-destructive">실패</span>}
                    </p>
                  ) : l.role === 'error' ? (
                    <div className="flex items-start gap-3">
                      <p className="flex-1 text-sm text-destructive">{l.text}</p>
                      {lastUser && i === s.lines.length - 1 && (
                        <Button variant="outline" size="sm" onClick={() => send(lastUser.text)}>
                          다시 보내기
                        </Button>
                      )}
                    </div>
                  ) : l.role === 'info' ? (
                    <p className="text-xs text-muted-foreground">{l.text}</p>
                  ) : l.role === 'user' ? (
                    <p className="break-keep whitespace-pre-wrap">{l.text}</p>
                  ) : (
                    <Md text={l.text} />
                  )}
                </div>
              )
            })}
            {s.busy && (
              <div className={who(s.lines[s.lines.length - 1] ?? line('user', '')) === 'Claude' ? 'mt-2' : 'mt-6 flex flex-col gap-2'}>
                {who(s.lines[s.lines.length - 1] ?? line('user', '')) !== 'Claude' && <span className="text-xs text-muted-foreground">Claude</span>}
                {s.draft ? <Md text={s.draft} streaming /> : <span className="text-sm text-muted-foreground">답을 준비하는 중입니다</span>}
              </div>
            )}
          </div>
        </div>

        <div className={`mx-auto flex w-full max-w-[68ch] shrink-0 flex-col gap-2 text-read ${narrow ? 'px-3 pb-3' : 'px-6 pb-6'}`}>
          <div className={narrow ? 'hidden' : 'flex flex-wrap gap-2'}>
            {quick(!!info?.lecture_id).map(([label, prompt]) => (
              <Button
                key={label}
                variant="outline"
                size="sm"
                onClick={() => {
                  setText((t) => (t.trim() ? `${t.trimEnd()}\n${prompt}` : prompt))
                  input.current?.focus()
                }}
              >
                {label}
              </Button>
            ))}
          </div>
          <div className="flex flex-col rounded-md border border-input has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-offset-2 has-[textarea:focus-visible]:outline-ring">
            <textarea
              ref={input}
              value={text}
              rows={narrow ? 2 : 3}
              aria-label="메시지"
              placeholder={info?.lecture_id ? '3번 슬라이드에서 헷갈리는 부분을 설명해줘' : '01회차와 02회차에서 if문 설명이 어떻게 다른지 알려줘'}
              className="resize-none bg-transparent px-3 py-2 text-base focus-visible:outline-none!"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Enter' && e.ctrlKey) {
                  e.preventDefault()
                  send()
                } else if (e.key === 'Escape' && s.busy) {
                  e.preventDefault()
                  stop()
                }
              }}
            />
            <div className="flex items-center justify-end gap-2 px-2 pb-2">
              {s.busy ? (
                <>
                  <span className="text-xs text-muted-foreground">
                    <kbd>Esc</kbd>
                  </span>
                  <Button variant="outline" size="sm" onClick={stop}>
                    중단
                  </Button>
                </>
              ) : (
                <>
                  <span className="text-xs text-muted-foreground">
                    <kbd>Ctrl</kbd> <kbd>Enter</kbd>
                  </span>
                  <Button size="sm" disabled={!text.trim()} onClick={() => send()}>
                    보내기
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {!compact && <aside className="flex min-h-0 flex-col gap-4 overflow-auto border-l bg-surface p-4 text-xs">
        <section className="flex flex-col gap-1">
          <h2 className="text-muted-foreground">범위</h2>
          <p className="text-sm">{scope}</p>
        </section>
        <section className="flex flex-col gap-1">
          <h2 className="text-muted-foreground">누적 사용량 (캐시 포함)</h2>
          <p className="text-sm">
            입력 <span className="font-mono">{k(s.tokens.in)}</span> · 출력 <span className="font-mono">{k(s.tokens.out)}</span>
          </p>
        </section>
        <p className="mt-auto text-muted-foreground">Claude는 이 범위의 노트만 lecnote 도구로 읽습니다. 파일 수정이나 인터넷 검색은 하지 않습니다.</p>
      </aside>}

      <Dialog open={deleting} onOpenChange={setDeleting}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>이 대화를 삭제할까요?</DialogTitle>
            <DialogDescription>메시지 기록이 모두 지워지고 되돌릴 수 없습니다. 회차 노트는 그대로입니다.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(false)}>
              취소
            </Button>
            <Button
              variant="destructive"
              onClick={() =>
                del(`/chats/${chat}`).then(
                  () => {
                    setDeleting(false)
                    drafts.delete(chat)
                    onDeleted()
                  },
                  (e) => {
                    setDeleting(false)
                    setError(`대화를 삭제하지 못했습니다. ${errText(e)}`)
                  },
                )
              }
            >
              대화 삭제
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** 대화 목록: 과목 전체 대화와 회차별 대화를 묶는다. 답하는 중이면 회색 점 */
function ChatList({ chats, current, onOpen }: { chats: ChatT[] | null; current: number; onOpen: (id: number) => void }) {
  if (!chats) return <p className="p-3 text-muted-foreground">불러오는 중입니다.</p>
  const groups = new Map<string, ChatT[]>()
  for (const c of chats) {
    const g = c.lecture_title ?? '과목 전체'
    groups.set(g, [...(groups.get(g) ?? []), c])
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3">
      {[...groups].map(([g, cs]) => (
        <section key={g} className="mb-3">
          <h2 className="truncate px-2 pb-1 text-xs text-muted-foreground">{g}</h2>
          <ol className="flex flex-col gap-1">
            {cs.map((c) => (
              <li key={c.id}>
                <button
                  className={`flex h-7 w-full items-center gap-2 rounded-md px-2 text-left ${c.id === current ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'}`}
                  aria-current={c.id === current ? 'page' : undefined}
                  onClick={() => onOpen(c.id)}
                >
                  <span className="min-w-0 flex-1 truncate">{c.title || '새 대화'}</span>
                  {c.busy && (
                    <span className="size-2 shrink-0 rounded-full bg-muted-foreground">
                      <span className="sr-only">답하는 중</span>
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  )
}

/** 마크다운 문단·칸 안의 `[?단어]`(확정하지 못한 단어)를 점선 밑줄로. 코드 블록은 건드리지 않음 */
function unsure(children: ReactNode): ReactNode {
  return Children.map(children, (c) => {
    if (typeof c === 'string') {
      const parts = c.split(/(\[\?[^\]]*\])/)
      return parts.length === 1
        ? c
        : parts.map((p, i) =>
            p.startsWith('[?') ? (
              <span key={i} className="underline decoration-lowconf decoration-dotted decoration-[1.5px] underline-offset-[3px]" title="확정하지 못한 단어">
                {p.slice(2, -1).trim()}
              </span>
            ) : (
              p
            ),
          )
    }
    if (isValidElement<{ children?: ReactNode }>(c) && c.type !== 'code') return cloneElement(c, undefined, unsure(c.props.children))
    return c
  })
}

const md: Components = {
  p: ({ children }) => <p>{unsure(children)}</p>,
  li: ({ children }) => <li>{unsure(children)}</li>,
  td: ({ children }) => <td>{unsure(children)}</td>,
  th: ({ children }) => <th>{unsure(children)}</th>,
  // 넓은 표는 가로 스크롤
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table>{children}</table>
    </div>
  ),
  // 링크는 앱 창을 벗어나지 않게 글자로만 (주소는 툴팁)
  a: ({ children, href }) => (
    <span className="underline underline-offset-[3px]" title={href}>
      {children}
    </span>
  ),
  // 원격 이미지는 불러오지 않는다
  img: ({ alt }) => <span className="text-muted-foreground">[이미지: {alt}]</span>,
  // ```mermaid 블록은 도식으로 (개념도)
  pre: ({ children }) => {
    const c = Children.only(children)
    if (isValidElement<{ className?: string; children?: ReactNode }>(c) && c.props.className?.includes('language-mermaid')) return <MermaidBlock code={String(c.props.children ?? '').trim()} />
    return <pre>{children}</pre>
  },
}

/** 답을 쓰는 중인지: 쓰는 중이면 도식을 그리지 않고 원문만 (글자마다 다시 그리며 오류가 깜빡이지 않게) */
const Streaming = createContext(false)
function MermaidBlock({ code }: { code: string }) {
  const streaming = useContext(Streaming)
  if (streaming)
    return (
      <pre>
        <code>{code}</code>
      </pre>
    )
  return <Mermaid code={code} />
}

/** GFM(표) + 한중일 강조 보정: 표준 규칙은 "**대입(assignment)**이다"처럼 괄호 뒤에 한글이 붙으면 굵게를 닫지 못한다 */
const REMARK = [remarkGfm, remarkCjkFriendly]

/** Claude 답: 마크다운(표, 코드). 쓰는 중이면 마지막 블록 끝에 고정 커서 (CSS .md.streaming) */
export function Md({ text, streaming }: { text: string; streaming?: boolean }) {
  return (
    <div className={`md break-keep ${streaming ? 'streaming' : ''}`}>
      <Streaming.Provider value={!!streaming}>
        <Markdown remarkPlugins={REMARK} components={md}>
          {text}
        </Markdown>
      </Streaming.Provider>
    </div>
  )
}
