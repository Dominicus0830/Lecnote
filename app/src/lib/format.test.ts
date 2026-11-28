// when() 자가 점검: node --test src/lib/format.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clozeParts, dueLabel, inlineParts, span, when } from './format.ts'

test('줄바꿈이 든 빈칸도 가린다', () => {
  assert.deepEqual(clozeParts('출력은 {{a\nb}}'), [
    { text: '출력은 ', blank: false },
    { text: 'a\nb', blank: true },
  ])
})

test('카드 글의 백틱은 코드, ** 는 지움', () => {
  assert.deepEqual(inlineParts('**대입** `=`과 비교 `==`'), [
    { text: '대입 ', code: false },
    { text: '=', code: true },
    { text: '과 비교 ', code: false },
    { text: '==', code: true },
  ])
})

test('복습 간격 표기', () => {
  assert.equal(span(600), '10분')
  assert.equal(span(3 * 86400), '3일')
  assert.equal(span(90 * 86400), '3개월')
  assert.equal(span(365 * 86400), '1년')
})

test('다음 복습: 현지 날짜 기준 오늘/내일/N일 뒤', () => {
  const now = new Date(2026, 10, 28, 23, 0)
  const at = (d: number, h: number) => new Date(2026, 10, d, h).getTime() / 1000
  assert.equal(dueLabel(at(28, 23), now), '오늘')
  assert.equal(dueLabel(at(29, 1), now), '내일')
  assert.equal(dueLabel(at(1 + 30, 9), now), '3일 뒤')
})

test('cloze 빈칸 나누기', () => {
  assert.deepEqual(clozeParts('{{cin}}은 {{ 입력 }} 스트림'), [
    { text: 'cin', blank: true },
    { text: '은 ', blank: false },
    { text: '입력', blank: true },
    { text: ' 스트림', blank: false },
  ])
})

test('현지 날짜 기준 오늘이면 시각, 아니면 날짜 (한국 새벽에도 UTC로 하루 밀리지 않음)', () => {
  const now = new Date(2026, 10, 28, 3, 0) // 현지 11월 28일 03:00 (UTC로는 27일일 수 있음)
  assert.equal(when('2026-11-28 02:10:00', now), '02:10')
  assert.equal(when('2026-11-27 23:50:00', now), '11.27')
})

test('시험 D-day는 현지 날짜 기준', async () => {
  const { dday } = await import('./format.ts')
  const now = new Date(2026, 10, 29, 23, 30)
  assert.equal(dday('2026-11-29', now), '오늘')
  assert.equal(dday('2026-12-10', now), 'D-11')
  assert.equal(dday('2026-11-28', now), '지남')
})
