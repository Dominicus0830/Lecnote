// Mermaid 도식 렌더러: 처음 쓸 때만 mermaid를 불러온다(번들 분리). securityLevel strict, 앱 테마(다크/라이트)에 맞춰 다시 그림. 실패하면 원문 + 안내
import { useEffect, useId, useState } from 'react'

const MIN_SCALE = 0.75
type MermaidApi = typeof import('mermaid').default
let api: Promise<MermaidApi> | null = null
const load = () => (api ??= import('mermaid').then((m) => m.default))

/** 앱 테마 (main.tsx가 html.dark를 토글) */
function useDark() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'))
  useEffect(() => {
    const o = new MutationObserver(() => setDark(document.documentElement.classList.contains('dark')))
    o.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => o.disconnect()
  }, [])
  return dark
}

export function Mermaid({ code }: { code: string }) {
  const id = 'm' + useId().replace(/[^a-zA-Z0-9]/g, '')
  const dark = useDark()
  const [svg, setSvg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    load()
      .then(async (m) => {
        // strict: 클릭 이벤트·HTML 라벨을 막고 결과를 정화한다 (연구 문서 F, loose 금지)
        // useMaxWidth false: 칸에 맞춰 줄이면 넓은 지도의 글자가 읽을 수 없게 작아진다 → 원래 크기 + 가로 스크롤
        m.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'neutral', fontFamily: 'inherit', flowchart: { useMaxWidth: false } })
        const r = await m.render(id, code)
        if (live) {
          setSvg(r.svg)
          setError(null)
        }
      })
      .catch((e) => {
        // render 실패 시 mermaid가 남긴 오류 요소 정리
        document.getElementById('d' + id)?.remove()
        if (live) setError(String(e?.message ?? e).split('\n')[0])
      })
    return () => {
      live = false
    }
  }, [code, dark, id])

  /** 칸 폭에 맞춰 줄이되 원래 크기의 75%까지만 (더 줄이면 글자를 못 읽음), 넘치면 가로 스크롤 */
  const fit = (el: HTMLDivElement | null) => {
    const s = el?.querySelector('svg')
    const w = Number(s?.getAttribute('width'))
    if (!el || !s || !w) return
    s.style.width = `${Math.max(Math.min(w, el.clientWidth), w * MIN_SCALE)}px`
  }

  if (error)
    return (
      <div className="flex flex-col gap-1">
        <p className="text-xs text-destructive">개념도를 그리지 못했습니다. {error}</p>
        <pre>
          <code>{code}</code>
        </pre>
      </div>
    )
  if (svg == null) return <p className="text-xs text-muted-foreground">개념도를 그리는 중입니다.</p>
  // svg는 mermaid가 strict 모드에서 DOMPurify로 정화한 결과
  return <div ref={fit} className="mermaid-figure overflow-x-auto" dangerouslySetInnerHTML={{ __html: svg }} />
}
