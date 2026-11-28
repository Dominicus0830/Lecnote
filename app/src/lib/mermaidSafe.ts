// Mermaid 코드·결과 정리: 링크·스타일·설정 지시문을 빼고(앱 창 이동·외부 요청 차단), 노드 수와 오류 줄을 읽는다. 노트·채팅·퀴즈 공용

/** 그리기 전에 뺄 줄: click(링크·콜백), style/classDef/linkStyle(url() 외부 요청), class */
const DROP = /^\s*(click|style|classDef|linkStyle|class)\b/i

/** 위험한 구문을 뺀 코드와 뺀 줄 수. frontmatter(---)와 %%{init}%% 지시문도 뺀다 */
export function cleanMermaid(code: string): { code: string; removed: number } {
  let removed = 0
  let s = code.replace(/^\s*---\n[\s\S]*?\n---\s*\n/, () => {
    removed++
    return ''
  })
  s = s.replace(/%%\{[\s\S]*?\}%%/g, () => {
    removed++
    return ''
  })
  const lines = s.split('\n').filter((l) => {
    const drop = DROP.test(l)
    if (drop) removed++
    return !drop
  })
  return { code: lines.join('\n').trim(), removed }
}

/** 그린 SVG에 남은 <a> 링크를 벗긴다 (내용은 남김) */
export const stripLinks = (svg: string) => svg.replace(/<a\b[^>]*>/gi, '').replace(/<\/a>/gi, '')

/** 모양이 붙은 노드 id 수 (A[..], B(..), C{..}, D>..]) — 빽빽한 지도 경고용 근사치 */
export function nodeCount(code: string) {
  const ids = new Set<string>()
  for (const m of code.matchAll(/(?:^|[\s;&|>-])([A-Za-z_][\w]*)\s*(?:\[|\(|\{|>)/gm)) ids.add(m[1])
  for (const kw of ['graph', 'flowchart', 'subgraph', 'end']) ids.delete(kw)
  return ids.size
}

/** mermaid 오류 문장 → 한국어 한 줄 (영어 원문과 끝 콜론을 그대로 보이지 않게) */
export function errorLine(msg: string) {
  const line = /line (\d+)/i.exec(msg)?.[1]
  return line ? `${line}번째 줄에 문법 오류가 있습니다.` : '문법 오류가 있습니다.'
}
