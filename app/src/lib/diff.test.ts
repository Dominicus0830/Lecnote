// diffWords 자가 점검: node --test src/lib/diff.test.ts (Node 22+ 타입 제거 실행)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { correctedTokens, diffStats, diffWords } from './diff.ts'

test('바뀐 단어와 숫자 변경', () => {
  const p = diffWords('나머지 연산자는 c인 으로 3 을 받는다', '나머지 연산자는 cin 으로 5 를 받는다')
  assert.deepEqual(
    p.map((x) => [x.t, x.s, !!x.num]),
    [
      ['same', '나머지 연산자는', false],
      ['del', 'c인', false],
      ['add', 'cin', false],
      ['same', '으로', false],
      ['del', '3 을', true],
      ['add', '5 를', true],
      ['same', '받는다', false],
    ],
  )
  assert.deepEqual(diffStats(p), { changes: 2, nums: 1 })
})

test('숫자는 그대로고 표기만 바뀌면 숫자 변경 아님', () => {
  const p = diffWords('분모가 0이래요 자', '분모가 [?0이래요] 자')
  assert.equal(p.filter((x) => x.num).length, 0)
  assert.equal(diffWords('a', 'a 32').find((x) => x.t === 'add')?.num, true)
})

test('같으면 같음 한 덩어리', () => {
  assert.deepEqual(diffWords('a b', 'a  b'), [{ t: 'same', s: 'a b' }])
})

test('자릿수 쉼표만 바뀌면 숫자 변경 아님', () => {
  assert.equal(diffWords('1,000 원', '1000 원').filter((x) => x.num).length, 0)
})

test('교정본 단어가 원문 발화와 확률을 받는다', () => {
  const utts = [
    { start_ms: 0, end_ms: 1000, text: '', words: [{ text: 'c인', p: 0.3 }, { text: '으로', p: 0.9 }] },
    { start_ms: 1000, end_ms: 2000, text: '', words: [{ text: '분모가', p: 0.9 }, { text: '0이래요', p: 0.4 }] },
  ]
  const paras = correctedTokens(utts, 'cin 으로\n\n분모가 [?0이래요]')
  assert.deepEqual(
    paras.map((p) => p.map((t) => [t.s, t.utt, t.p ?? null, !!t.unsure])),
    [
      [['cin', 0, null, false], ['으로', 0, 0.9, false]],
      [['분모가', 1, 0.9, false], ['0이래요', 1, 0.4, true]],
    ],
  )
})
