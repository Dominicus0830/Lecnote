// Canvas 연결 화면: 주소·액세스 토큰 입력(토큰은 daemon이 Windows 자격 증명 관리자에만 저장), 연결 해제, 수강 과목 → lecnote 과목으로 가져오기
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { errText, getJson, postJson, type CanvasCourse, type CanvasStatus, type Subject } from '@/lib/api'

export function CanvasSettings({ subjects, onImported }: { subjects: Subject[]; onImported: () => void }) {
  const [status, setStatus] = useState<CanvasStatus | null>(null)
  const [base, setBase] = useState('')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [courses, setCourses] = useState<CanvasCourse[] | null>(null)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [msg, setMsg] = useState<string | null>(null)

  const loadStatus = () =>
    getJson<CanvasStatus>('/canvas/status').then(
      (s) => {
        setStatus(s)
        setBase((b) => b || s.base)
        if (s.connected) loadCourses()
      },
      (e) => setError(errText(e)),
    )
  const loadCourses = () =>
    getJson<CanvasCourse[]>('/canvas/courses').then(
      (c) => {
        setCourses(c)
        setError(null)
      },
      (e) => setError(`수강 과목을 불러오지 못했습니다. ${errText(e)}`),
    )
  useEffect(() => {
    loadStatus()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const connect = () => {
    if (busy || !token.trim()) return
    setBusy(true)
    setError(null)
    postJson('/canvas/connect', { base, token })
      .then(
        () => {
          // 입력칸의 토큰은 바로 지운다 (화면·메모리에 남기지 않게)
          setToken('')
          loadStatus()
        },
        (e) => setError(`연결하지 못했습니다. ${errText(e)}`),
      )
      .finally(() => setBusy(false))
  }
  const disconnect = () =>
    postJson('/canvas/disconnect', {}).then(
      () => {
        setCourses(null)
        loadStatus()
      },
      (e) => setError(errText(e)),
    )
  const importPicked = () => {
    const list = (courses ?? []).filter((c) => picked.has(c.id)).map((c) => ({ id: c.id, name: c.name }))
    if (!list.length) return
    setBusy(true)
    postJson('/canvas/import', { courses: list })
      .then(
        () => {
          setPicked(new Set())
          setMsg(`과목 ${list.length}개를 가져왔습니다. 과목 메뉴의 Canvas에서 동기화하세요.`)
          onImported()
        },
        (e) => setError(`가져오지 못했습니다. ${errText(e)}`),
      )
      .finally(() => setBusy(false))
  }

  const linked = new Map(subjects.filter((s) => s.canvas_course != null).map((s) => [s.canvas_course!, s.name]))
  return (
    <div className="flex max-w-3xl flex-col gap-6 p-6">
      <h1 className="text-xl font-semibold">Canvas 연결</h1>
      {error && <p className="text-xs text-destructive">{error}</p>}
      {!status && !error && <p className="text-muted-foreground">불러오는 중입니다.</p>}

      {status && !status.connected && (
        <section className="flex flex-col gap-4">
          <p className="text-muted-foreground">
            학교 e-campus(Canvas)의 공지·과제·파일·강의계획서를 읽기만 합니다. 제출하거나 바꾸는 일은 하지 않습니다.
          </p>
          <ol className="flex list-decimal flex-col gap-1 pl-5 text-muted-foreground">
            <li>e-campus에 로그인 → 왼쪽 "계정" → "설정"</li>
            <li>"승인된 통합" 아래 "새 액세스 토큰" → 목적은 lecnote, 만료일은 학기 끝 정도로 짧게</li>
            <li>만든 토큰을 아래에 붙여 넣고 연결 (토큰은 다시 볼 수 없으니 이 창에서 바로)</li>
          </ol>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Canvas 주소</span>
            <Input value={base} onChange={(e) => setBase(e.target.value)} placeholder={status.default_base} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">액세스 토큰</span>
            <Input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && connect()}
            />
          </label>
          <p className="text-xs text-muted-foreground">토큰은 Windows 자격 증명 관리자에만 저장하고, 파일·로그·Claude에는 넘기지 않습니다.</p>
          <div>
            <Button disabled={busy || !token.trim()} onClick={connect}>
              {busy ? '확인하는 중입니다' : '연결'}
            </Button>
          </div>
        </section>
      )}

      {status?.connected && (
        <>
          <section className="flex items-center gap-3 border-b pb-4">
            <p className="flex-1">
              {status.user ? `${status.user} 계정으로 연결됨` : '연결됨'} <span className="text-xs text-muted-foreground">{status.base}</span>
            </p>
            <Button variant="outline" size="sm" onClick={disconnect}>
              연결 해제
            </Button>
          </section>
          <p className="-mt-4 text-xs text-muted-foreground">연결 해제는 이 PC에서 토큰을 지웁니다. Canvas 쪽 토큰은 e-campus 설정에서 직접 삭제하세요.</p>

          <section className="flex flex-col gap-2">
            <div className="flex h-8 items-center border-b">
              <h2 className="flex-1 text-xs text-muted-foreground">수강 과목</h2>
              <Button size="sm" disabled={busy || picked.size === 0} onClick={importPicked}>
                과목으로 가져오기
              </Button>
            </div>
            {msg && <p className="text-xs text-muted-foreground">{msg}</p>}
            {!courses && !error && <p className="py-3 text-muted-foreground">불러오는 중입니다.</p>}
            {courses?.length === 0 && <p className="py-3 text-muted-foreground">수강 중인 과목이 없습니다.</p>}
            <ul>
              {courses?.map((c) => {
                const name = linked.get(c.id)
                return (
                  <li key={c.id}>
                    <label className="flex h-10 items-center gap-3 border-b px-1 hover:bg-muted/60">
                      <input
                        type="checkbox"
                        aria-label={c.name}
                        disabled={!!name}
                        checked={!!name || picked.has(c.id)}
                        onChange={() => setPicked((p) => (p.has(c.id) ? new Set([...p].filter((x) => x !== c.id)) : new Set(p).add(c.id)))}
                        className="size-4 accent-[var(--primary)]"
                      />
                      <span className="min-w-0 flex-1 truncate">{c.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{name ? `연결됨 · ${name}` : (c.term ?? '')}</span>
                    </label>
                  </li>
                )
              })}
            </ul>
          </section>
        </>
      )}
    </div>
  )
}
