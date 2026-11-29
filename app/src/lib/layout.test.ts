// layout.ts 자가 점검: node --test src/lib/layout.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { arrange } from './layout.ts'

const p = (key: string, stack = false) => ({ key, stack })
const shape = (a: ReturnType<typeof arrange>) => a.cols.map((c) => c.map((g) => g.map((x) => x.key).join('+')).join('/')).join(' | ')

test('넓으면 사이드바·본문·오른쪽·옆 창 3열 (6단)', () => {
  const a = arrange(2800, true, true, [p('a'), p('b'), p('c')])
  assert.deepEqual([a.side, a.info, a.paneOverlay], [true, true, false])
  assert.equal(shape(a), 'a | b | c')
})

test('좁아지면 옆 창 열부터 줄여 위아래로 쌓는다', () => {
  // 264 + 440 + 312 + 400*2 = 1816
  const a = arrange(1816, true, true, [p('a'), p('b'), p('c')])
  assert.equal(shape(a), 'a | b/c')
  assert.ok(a.info, '오른쪽 패널은 아직 펼침')
})

test('한 열에 3칸을 넘으면 맨 아래 칸의 탭', () => {
  const a = arrange(1500, true, true, [p('a'), p('b'), p('c'), p('d')])
  assert.equal(shape(a), 'a/b/c+d')
})

test('열이 하나가 되면 오른쪽 패널 → 사이드바 순으로 겹친다', () => {
  assert.deepEqual(
    [1416, 1104, 840, 700].map((w) => {
      const a = arrange(w, true, true, [p('a')])
      return [a.info, a.side, a.paneOverlay]
    }),
    [
      [true, true, false],
      [false, true, false],
      [false, false, false],
      [false, false, true],
    ],
  )
})

test('위아래로 붙인 창은 앞 열 아래 칸', () => {
  assert.equal(shape(arrange(3000, true, true, [p('a'), p('b', true), p('c')])), 'a/b | c')
})

test('옆 창이 없으면 겹칠 것도 없다', () => {
  const a = arrange(500, true, true, [])
  assert.deepEqual([a.side, a.info, a.paneOverlay, a.cols.length], [false, false, false, 0])
})
