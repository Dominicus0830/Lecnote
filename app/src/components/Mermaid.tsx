// Mermaid 도식 렌더러: 처음 쓸 때만 mermaid를 불러온다(번들 분리). securityLevel strict + 링크·스타일 구문 제거, 앱 테마에 맞춰 다시 그림, 실패하면 원문 + 안내. 가린 관계 라벨은 눌러서 하나씩 공개
import { useEffect, useId, useRef, useState } from 'react'
import { cleanMermaid, errorLine, nodeCount, stripLinks } from '@/lib/mermaidSafe'

/** 칸에 맞춰 줄이되 원래 크기의 이 비율까지만 (더 줄이면 글자를 못 읽음), 넘치면 가로 스크롤 */
const MIN_SCALE = 0.75
/** 연구 문서 F: 노드가 이보다 많으면 빽빽하다고 알린다 */
const MAX_NODES = 20

type MermaidApi = typeof import('mermaid').default
let api: Promise<MermaidApi> | null = null
let theme: string | null = null
let seq = 0
const load = () =>
  (api ??= import('mermaid').then(
    (m) => m.default,
    (e) => {
      api = null // 불러오기 실패는 다음에 다시 시도
      throw e
    },
  ))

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

export function Mermaid({ code: raw, label }: { code: string; label?: string }) {
  const base = 'm' + useId().replace(/[^a-zA-Z0-9]/g, '')
  const dark = useDark()
  const [svg, setSvg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const { code, removed } = cleanMermaid(raw)
  const nodes = nodeCount(code)

  useEffect(() => {
    let live = true
    // 그릴 때마다 새 id: 같은 id면 mermaid가 화면의 이전 SVG를 먼저 지워 높이가 무너진다
    const id = `${base}-${++seq}`
    load()
      .then(async (m) => {
        const t = dark ? 'dark' : 'neutral'
        if (theme !== t) {
          // strict: 클릭 콜백·HTML 라벨을 막고 결과를 정화한다 (연구 문서 F, loose 금지). 오류 그림은 화면에 그리지 않음
          m.initialize({ startOnLoad: false, securityLevel: 'strict', theme: t, fontFamily: 'inherit', suppressErrorRendering: true, flowchart: { useMaxWidth: false } })
          theme = t
        }
        const r = await m.render(id, code)
        if (live) {
          setSvg(stripLinks(r.svg))
          setError(null)
        }
      })
      .catch((e) => {
        document.getElementById('d' + id)?.remove()
        if (live) setError(errorLine(String(e?.message ?? e)))
      })
    return () => {
      live = false
    }
  }, [code, dark, base])

  // 원래 크기를 넘지 않게, 75% 아래로는 줄지 않게 (창 크기가 바뀌어도 CSS가 맞춤)
  useEffect(() => {
    const s = box.current?.querySelector('svg')
    const w = Number(s?.getAttribute('width'))
    if (!s || !w) return
    s.style.width = '100%'
    s.style.maxWidth = `${w}px`
    s.style.minWidth = `${w * MIN_SCALE}px`
  }, [svg])

  if (error)
    return (
      <div className="flex flex-col gap-1">
        <p className="text-xs text-destructive">개념도를 그리지 못했습니다. {error}</p>
        <pre>
          <code>{code}</code>
        </pre>
      </div>
    )
  if (svg == null) return <div className="flex min-h-40 items-center text-xs text-muted-foreground">개념도를 그리는 중입니다.</div>
  return (
    <div className="flex flex-col gap-1">
      {/* svg는 mermaid strict 모드 DOMPurify 정화 + 링크 제거 결과 */}
      <div
        ref={box}
        className="mermaid-figure overflow-x-auto"
        role={code.includes('accTitle') ? undefined : 'img'}
        aria-label={code.includes('accTitle') ? undefined : (label ?? '도식')}
        onClickCapture={(e) => {
          const t = e.target as Element
          // 링크는 어떤 경우에도 따라가지 않는다
          if (t.closest('a')) e.preventDefault()
          // 가린 관계 라벨은 눌러서 하나씩 공개
          t.closest('span.edgeLabel')?.classList.add('shown')
        }}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
      {(nodes > MAX_NODES || removed > 0) && (
        <p className="text-xs text-muted-foreground">
          {nodes > MAX_NODES && (
            <>
              노드가 <span className="font-mono">{nodes}</span>개라 빽빽합니다. 대화에서 나눠 그려 달라고 해 보세요.{' '}
            </>
          )}
          {removed > 0 && (
            <>
              링크·스타일 구문 <span className="font-mono">{removed}</span>줄은 빼고 그렸습니다.
            </>
          )}
        </p>
      )}
    </div>
  )
}
