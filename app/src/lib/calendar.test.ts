// calendar.ts 자가 점검: node --test src/lib/calendar.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { byDay, localDay, monthGrid, subjectColor, upcoming, ymd } from './calendar.ts'

test('달력은 일요일부터 6주', () => {
  const nov = monthGrid(2026, 10)
  assert.equal(nov.length, 42)
  assert.equal(ymd(nov[0]), '2026-11-01', '11월 1일은 일요일')
  assert.equal(ymd(monthGrid(2026, 11)[0]), '2026-11-29', '12월 1일(화) 앞은 11월 29일(일)부터')
})

test('Canvas 시각은 현지 날짜로, 시험 날짜는 그대로', () => {
  const late = new Date(2026, 11, 5, 23, 59)
  assert.equal(localDay(late.toISOString()), '2026-12-05')
  assert.equal(localDay('2026-12-15'), '2026-12-15')
  const m = byDay([
    { subject_id: 1, subject: 'a', kind: 'exam', title: '기말', at: '2026-12-05', id: 1 },
    { subject_id: 1, subject: 'a', kind: 'assignment', title: '과제', at: late.toISOString(), id: 2 },
  ])
  assert.equal(m.get('2026-12-05')?.length, 2)
})

test('시험은 그날 끝까지 남은 일', () => {
  const now = new Date(2026, 11, 5, 18, 0)
  assert.ok(upcoming({ subject_id: 1, subject: 'a', kind: 'exam', title: '', at: '2026-12-05', id: 1 }, now))
  assert.ok(!upcoming({ subject_id: 1, subject: 'a', kind: 'assignment', title: '', at: new Date(2026, 11, 5, 9).toISOString(), id: 1 }, now))
})

test('과목 색은 id 순서로 고정', () => {
  assert.equal(subjectColor([7, 3], 3), subjectColor([3], 3))
  assert.notEqual(subjectColor([3, 7], 3), subjectColor([3, 7], 7))
})
