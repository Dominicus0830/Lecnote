// ⑦ 학습 대화: 왼쪽 이 과목 대화 목록, 가운데 대화(문서처럼, 도구 호출은 한 줄), 오른쪽 범위·사용량. Claude Code headless를 daemon이 띄운다
import { useEffect, useReducer, useRef, useState } from 'react'
import { ArrowLeft, Pencil, Plus, Trash2 } from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { del, errText, getJson, patchJson, postJson, watchChat, type Chat as ChatT, type ChatEvent, type ChatMessage } from '@/lib/api'

type Line = ChatMessage & { pending?: boolean; toolId?: string }
type S = { lines: Line[]; draft: string; busy: boolean; tokens: { in: number; out: number } }
type A = { t: 'load'; lines: Line[]; busy: boolean; tokens: S['tokens'] } | { t: 'send'; text: string } | { t: 'ev'; e: ChatEvent } | { t: 'fail'; text: string }

let tmp = -1
function reduce(s: S, a: A): S {
  if (a.t === 'load') return { ...s, lines: a.lines, busy: a.busy, tokens: a.tokens, draft: '' }
  if (a.t === 'send') return { ...s, busy: true, lines: [...s.lines, { id: tmp--, role: 'user', text: a.text, meta: null, created_at: '' }] }
  if (a.t === 'fail') return { ...s, busy: false, lines: [...s.lines, { id: tmp--, role: 'error', text: a.text, meta: null, created_at: '' }] }
  const e = a.e
  switch (e.kind) {
    case 'text':
      return { ...s, busy: true, draft: s.draft + e.data.text }
    case 'message':
      return { ...s, draft: '', lines: [...s.lines, { id: e.data.id, role: 'assistant', text: e.data.text, meta: null, created_at: '' }] }
    case 'tool':
      return {
        ...s,
        draft: '',
        lines: [...s.lines, { id: tmp--, role: 'tool', text: '', meta: { name: e.data.name, input: e.data.input, ok: true }, created_at: '', pending: true, toolId: e.data.id }],
      }
    case 'tool_done':
      return { ...s, lines: s.lines.map((l) => (l.toolId === e.data.id ? { ...l, pending: false, meta: l.meta && { ...l.meta, ok: e.data.ok } } : l)) }
    case 'done':
      return { ...s, busy: false, tokens: { in: s.tokens.in + e.data.tokens_in, out: s.tokens.out + e.data.tokens_out } }
    case 'error':
      return { ...s, busy: false, draft: '', lines: [...s.lines, { id: tmp--, role: 'error', text: e.data.text, meta: null, created_at: '' }] }
    case 'stopped':
      return { ...s, busy: false, draft: '', lines: [...s.lines, { id: tmp--, role: 'error', text: '중단했습니다. 다음 메시지를 보내면 이어서 대화합니다.', meta: null, created_at: '' }] }
  }
}

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

/** 빠른 명령: 입력칸만 채운다 (바로 보내지 않음, PROMPT 10.5) */
const QUICK = [
  ['요약', '이 범위 내용을 슬라이드 순서대로 요약해줘. 슬라이드 번호를 붙여서.'],
  ['핵심 개념', '시험에 나올 만한 핵심 개념을 표로 정리해줘. 개념 | 설명 | 근거 슬라이드.'],
  ['예상 문제', '예상 문제 5개를 만들어줘. 정답과 근거 슬라이드는 맨 아래에 따로.'],
] as const

type Props = {
  chat: number
  subjectName: string
  chats: ChatT[]
  onOpen: (id: number) => void
  onNew: () => void
  onBack: () => void
  /** 대화 목록(제목·시각) 다시 읽기 */
  onChanged: () => void
  onDeleted: () => void
}

/** 아이콘 버튼 + 이름 툴팁 */
function Icon({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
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

/** Claude Code 설치 여부 (앱 실행 중 한 번만 확인) */
let claudeStatus: Promise<{ installed: boolean; version?: string }> | null = null

export function Chat({ chat, subjectName, chats, onOpen, onNew, onBack, onChanged, onDeleted }: Props) {
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [installed, setInstalled] = useState(true)
  const [s, dispatch] = useReducer(reduce, { lines: [], draft: '', busy: false, tokens: { in: 0, out: 0 } })
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const end = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const info = chats.find((c) => c.id === chat)

  useEffect(() => {
    claudeStatus ??= getJson<{ installed: boolean }>('/claude/status')
    claudeStatus.then((r) => setInstalled(r.installed), () => {})
  }, [])

  const rename = async () => {
    setRenaming(false)
    if (!name.trim() || name.trim() === info?.title) return
    try {
      await patchJson(`/chats/${chat}`, { title: name })
      onChanged()
    } catch (e) {
      setError(errText(e))
    }
  }

  useEffect(() => {
    getJson<{ chat: ChatT; messages: ChatMessage[] }>(`/chats/${chat}`).then(
      (r) => dispatch({ t: 'load', lines: r.messages, busy: r.chat.busy, tokens: { in: r.chat.tokens_in, out: r.chat.tokens_out } }),
      (e) => setError(errText(e)),
    )
    return watchChat(chat, (e) => {
      dispatch({ t: 'ev', e })
      if (e.kind === 'done' || e.kind === 'message') onChanged()
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat])

  // 새 줄이 생기면 아래로 (사용자가 위를 읽는 중이어도 답이 끝나면 한 번)
  // 중괄호 필수: 최신 Chromium의 scrollIntoView는 Promise를 돌려줘서 그대로 반환하면 React가 정리 함수로 착각한다
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [s.lines.length, s.busy])

  const send = async (t = text) => {
    const v = t.trim()
    if (!v || s.busy) return
    setText('')
    dispatch({ t: 'send', text: v })
    try {
      await postJson(`/chats/${chat}/messages`, { text: v })
      onChanged()
    } catch (e) {
      dispatch({ t: 'fail', text: errText(e) })
    }
  }
  const lastUser = [...s.lines].reverse().find((l) => l.role === 'user')

  return (
    <div className="grid h-full grid-cols-[220px_minmax(0,1fr)_240px]">
      <aside className="flex min-h-0 flex-col border-r">
        <div className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
          <Button variant="ghost" size="icon-sm" aria-label={`${subjectName}(으)로 돌아가기`} onClick={onBack}>
            <ArrowLeft strokeWidth={1.75} />
          </Button>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{subjectName}</span>
          <Button variant="ghost" size="icon-sm" aria-label="새 대화" onClick={onNew}>
            <Plus strokeWidth={1.75} />
          </Button>
        </div>
        <ol className="min-h-0 flex-1 overflow-auto p-2">
          {chats.map((c) => (
            <li key={c.id}>
              <button
                className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-left ${c.id === chat ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
                aria-current={c.id === chat ? 'page' : undefined}
                onClick={() => onOpen(c.id)}
              >
                <span className="min-w-0 flex-1 truncate">{c.title || '새 대화'}</span>
                {c.busy && (
                  <span className="size-1.5 shrink-0 rounded-full bg-primary">
                    <span className="sr-only">답하는 중</span>
                  </span>
                )}
              </button>
            </li>
          ))}
        </ol>
      </aside>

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
                else if (e.key === 'Escape') setRenaming(false)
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
        </div>
        {!installed && (
          <p className="border-b px-6 py-2 text-xs text-destructive">
            Claude Code를 찾을 수 없습니다. 설치한 뒤 터미널에서 <code className="font-mono">claude</code>를 한 번 실행해 로그인하세요.
          </p>
        )}
        <div className="min-h-0 flex-1 overflow-auto">
          <div className="mx-auto flex max-w-[68ch] flex-col gap-6 px-6 py-6">
            {error && <p className="text-destructive">대화를 불러오지 못했습니다. {error}</p>}
            {s.lines.length === 0 && !s.busy && !error && (
              <p className="text-muted-foreground">
                {info?.lecture_title ? `${info.lecture_title} 회차` : `${subjectName} 전체`}에 대해 묻거나, 아래 빠른 명령으로 시작하세요.
              </p>
            )}
            {s.lines.map((l) =>
              l.role === 'tool' ? (
                <p key={l.id} className="-mt-4 font-mono text-xs text-muted-foreground">
                  ▸ {l.meta?.name} {l.meta?.input} {l.pending ? '…' : l.meta?.ok ? '✓' : '✕'}
                </p>
              ) : l.role === 'error' ? (
                <div key={l.id} className="flex items-start gap-3">
                  <p className="flex-1 text-destructive">{l.text}</p>
                  {lastUser && l === s.lines[s.lines.length - 1] && (
                    <Button variant="outline" size="sm" onClick={() => send(lastUser.text)}>
                      다시 보내기
                    </Button>
                  )}
                </div>
              ) : (
                <div key={l.id} className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">{l.role === 'user' ? '나' : 'Claude'}</span>
                  {l.role === 'user' ? <p className="text-read break-keep whitespace-pre-wrap">{l.text}</p> : <Md text={l.text} />}
                </div>
              ),
            )}
            {s.busy && (
              <div className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">Claude</span>
                {s.draft ? <Md text={s.draft} cursor /> : <span className="text-muted-foreground">자료를 읽는 중입니다…</span>}
              </div>
            )}
            <div ref={end} />
          </div>
        </div>

        <div className="mx-auto flex w-full max-w-[68ch] shrink-0 flex-col gap-2 px-6 pb-6">
          <div className="flex gap-2">
            {QUICK.map(([label, prompt]) => (
              <Button
                key={label}
                variant="outline"
                size="sm"
                onClick={() => {
                  setText(prompt)
                  input.current?.focus()
                }}
              >
                {label}
              </Button>
            ))}
          </div>
          <div className="flex flex-col rounded-md border border-input focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring">
            <textarea
              ref={input}
              value={text}
              rows={3}
              aria-label="메시지"
              placeholder="3번 슬라이드에서 헷갈리는 부분을 설명해줘"
              className="resize-none bg-transparent px-3 py-2 focus-visible:outline-none!"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && e.ctrlKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  send()
                }
              }}
            />
            <div className="flex items-center justify-end gap-2 px-2 pb-2">
              {s.busy ? (
                <Button variant="outline" size="sm" onClick={() => postJson(`/chats/${chat}/stop`, {})}>
                  중단
                </Button>
              ) : (
                <>
                  <span className="text-xs text-muted-foreground">
                    <kbd>Ctrl</kbd> <kbd>Enter</kbd>
                  </span>
                  <Button size="sm" onClick={() => send()}>
                    보내기
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      <aside className="flex min-h-0 flex-col gap-4 overflow-auto border-l p-4 text-xs">
        <section className="flex flex-col gap-1">
          <h2 className="text-muted-foreground">범위</h2>
          <p className="text-sm">{info?.lecture_title ?? `${subjectName} 전체`}</p>
        </section>
        <section className="flex flex-col gap-1">
          <h2 className="text-muted-foreground">사용량</h2>
          <p className="text-sm">
            입력 <span className="font-mono">{k(s.tokens.in)}</span> · 출력 <span className="font-mono">{k(s.tokens.out)}</span>
          </p>
        </section>
        <p className="mt-auto text-muted-foreground">Claude는 이 범위의 노트만 lecnote 도구로 읽습니다. 파일 수정이나 인터넷 검색은 하지 않습니다.</p>
      </aside>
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
                    onDeleted()
                  },
                  (e) => {
                    setDeleting(false)
                    setError(errText(e))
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

/** Claude 답: 마크다운(표, 코드). 쓰는 중이면 끝에 블록 커서 */
function Md({ text, cursor }: { text: string; cursor?: boolean }) {
  return (
    <div className="md text-read break-keep">
      <Markdown remarkPlugins={[remarkGfm]}>{text}</Markdown>
      {/* 깜빡임 없는 고정 블록 커서 (pulse 금지, 체크리스트 G19) */}
      {cursor && <span className="ml-0.5 inline-block h-4 w-2 translate-y-0.5 bg-muted-foreground" aria-hidden />}
    </div>
  )
}
