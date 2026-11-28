// exportNote 자가 점검: node --test src/lib/exportNote.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileName, noteHtml } from './exportNote.ts'

test('제목은 이스케이프, 본문은 그대로', () => {
  const html = noteHtml('<중간> 대비', '학습 자료', '<h2>범위</h2>')
  assert.ok(html.includes('<title>&lt;중간&gt; 대비</title>'))
  assert.ok(html.includes('<h2>범위</h2>'))
  assert.ok(html.startsWith('<!doctype html>'))
})

test('파일 이름에서 Windows 금지 글자를 뺀다', () => {
  assert.equal(fileName('중간고사: 1/2 범위?'), '중간고사 1 2 범위.html')
  assert.equal(fileName('***'), '노트.html')
})
