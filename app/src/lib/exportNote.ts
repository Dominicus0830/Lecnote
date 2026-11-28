// 노트 내보내기: 화면에 그린 본문(HTML, 개념도 SVG 포함)을 스타일을 품은 HTML 문서 한 장으로. 앱 밖에서 열어도 같은 모양

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** 앱의 .md 스타일을 옮긴 인쇄용 CSS (Tailwind 없이도 보이게) */
const CSS = `
body { margin: 0; background: #fff; color: #1a1a1a; font: 16px/1.75 "Pretendard Variable", Pretendard, "Malgun Gothic", sans-serif; word-break: keep-all; }
main { max-width: 760px; margin: 40px auto; padding: 0 24px; }
h1 { font-size: 26px; line-height: 1.35; margin: 0 0 8px; }
.meta { color: #666; font-size: 13px; margin-bottom: 28px; }
h2, h3 { font-size: 19px; line-height: 1.45; margin: 28px 0 8px; font-weight: 600; }
h4, h5, h6 { font-size: 16px; margin: 20px 0 6px; font-weight: 600; }
p, ul, ol, table, pre, blockquote { margin: 10px 0; }
ul, ol { padding-left: 22px; }
em { font-style: normal; font-weight: 500; }
code { font-family: "JetBrains Mono", Consolas, monospace; font-size: 0.875em; background: #f2f2f2; border-radius: 4px; padding: 1px 4px; font-variant-ligatures: none; }
pre { background: #f6f6f6; border-radius: 6px; padding: 12px 14px; overflow-x: auto; }
pre code { background: none; padding: 0; }
table { border-collapse: collapse; width: 100%; font-size: 14px; }
th, td { border: 1px solid #ddd; padding: 6px 8px; text-align: left; vertical-align: top; }
th { background: #f6f6f6; font-weight: 600; }
blockquote { border-left: 2px solid #ccc; padding-left: 12px; color: #444; }
hr { border: 0; border-top: 1px solid #ddd; margin: 24px 0; }
svg { max-width: 100%; height: auto; }
@media print { main { margin: 0 auto; } pre, table, svg { break-inside: avoid; } }
`

/** 제목·설명·본문 HTML → 완결된 HTML 문서 */
export function noteHtml(title: string, meta: string, body: string) {
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>${CSS}</style></head>
<body><main><h1>${esc(title)}</h1><p class="meta">${esc(meta)}</p>
${body}
</main></body></html>
`
}

/** 파일 이름으로 못 쓰는 글자를 뺀다 (Windows) */
export const fileName = (title: string) => (title.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim() || '노트') + '.html'
