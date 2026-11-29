// 음성 인식 모델이 없을 때 본문 위 한 줄: 모델 받기(3.1GB, 끊기면 이어 받기)와 진행률. 모델이 있으면 아무것도 그리지 않는다 (P7)
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { errText, getJson, postJson } from '@/lib/api'
import { bytes } from '@/lib/format'

type Status = { ready: boolean; path: string; total: number; got: number; running: boolean; error: string | null }

export function ModelBanner() {
  const [s, setS] = useState<Status | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = () => getJson<Status>('/models/status').then(setS, () => {})
  useEffect(() => {
    load()
  }, [])
  // 받는 중이면 1초마다 진행률
  useEffect(() => {
    if (!s?.running) return
    const t = setInterval(load, 1000)
    return () => clearInterval(t)
  }, [s?.running])
  if (!s || s.ready) return null
  const pct = s.total ? Math.floor((s.got / s.total) * 100) : 0
  return (
    <div className="flex shrink-0 items-center gap-3 border-b px-6 py-2 text-sm">
      {s.running ? (
        <>
          <span className="shrink-0">음성 인식 모델을 받는 중입니다.</span>
          <span className="h-1 w-40 overflow-hidden rounded-sm bg-muted">
            <span className="block h-full bg-primary" style={{ width: `${pct}%` }} />
          </span>
          <span className="font-mono text-xs text-muted-foreground">
            {bytes(s.got)} / {bytes(s.total)} · {pct}%
          </span>
        </>
      ) : (
        <>
          <span className="min-w-0 flex-1">
            음성 인식 모델({bytes(s.total)})이 없어 회차를 처리할 수 없습니다.{' '}
            {(error ?? s.error) && <span className="text-destructive">{error ?? s.error}</span>}
          </span>
          <Button
            size="sm"
            onClick={() =>
              postJson<Status>('/models/download', {}).then(
                (r) => {
                  setError(null)
                  setS(r)
                },
                (e) => setError(errText(e)),
              )
            }
          >
            {s.got > 0 || s.error ? '이어 받기' : '모델 받기'}
          </Button>
        </>
      )}
    </div>
  )
}
