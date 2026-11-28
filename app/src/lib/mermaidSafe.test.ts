// mermaidSafe 자가 점검: node --test src/lib/mermaidSafe.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanMermaid, errorLine, nodeCount, stripLinks } from './mermaidSafe.ts'

test('링크·스타일·설정 지시문을 뺀다', () => {
  const src = '---\nconfig:\n  themeCSS: "x"\n---\ngraph LR\n%%{init: {"theme":"dark"}}%%\n  A[제어문] -->|선택| B[if]\n  click A href "https://evil"\n  style B fill:url(https://x)\n  classDef k fill:#f00\n  linkStyle 0 stroke:red'
  const r = cleanMermaid(src)
  assert.equal(r.code, 'graph LR\n\n  A[제어문] -->|선택| B[if]')
  assert.equal(r.removed, 6)
  assert.equal(cleanMermaid('graph TD\nA-->B').removed, 0)
})

test('SVG의 a 태그를 벗긴다', () => {
  assert.equal(stripLinks('<g><a xlink:href="https://x"><rect/></a></g>'), '<g><rect/></g>')
})

test('노드 수 근사', () => {
  assert.equal(nodeCount('graph LR\n  A[제어문] -->|선택| B[if-else]\n  A -->|반복| C(while)\n  B --> D{조건}'), 4)
})

test('오류 문장은 한국어로', () => {
  assert.equal(errorLine('Parse error on line 3:\n...'), '3번째 줄에 문법 오류가 있습니다.')
  assert.equal(errorLine('Lexical error'), '문법 오류가 있습니다.')
})
