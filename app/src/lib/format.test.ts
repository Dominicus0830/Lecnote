// when() 자가 점검: node --test src/lib/format.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { when } from './format.ts'

test('현지 날짜 기준 오늘이면 시각, 아니면 날짜 (한국 새벽에도 UTC로 하루 밀리지 않음)', () => {
  const now = new Date(2026, 10, 28, 3, 0) // 현지 11월 28일 03:00 (UTC로는 27일일 수 있음)
  assert.equal(when('2026-11-28 02:10:00', now), '02:10')
  assert.equal(when('2026-11-27 23:50:00', now), '11.27')
})
