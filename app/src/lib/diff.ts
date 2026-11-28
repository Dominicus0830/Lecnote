// 원문 ↔ 교정본 단어 단위 대응 (LCS): 차이 보기, 그리고 교정본 단어를 원문 발화 시각·확률에 잇기
import type { Utterance } from './api'

export type Part = { t: 'same' | 'del' | 'add'; s: string; num?: boolean }

// ponytail: O(n·m) LCS 표. 슬라이드 하나(수백 단어)라 충분, 수천 단어면 Myers로
/** x, y를 같은 순서로 훑으며 same(i,j) / del(i) / add(j)를 차례로 부른다. 삭제를 추가보다 먼저 */
function walk(x: string[], y: string[], on: (t: Part['t'], i: number, j: number) => void) {
  const n = x.length
  const m = y.length
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) on('same', i++, j++)
    else if (i < n && (j === m || L[i + 1][j] >= L[i][j + 1])) on('del', i++, j)
    else on('add', i, j++)
  }
}

export function diffWords(a: string, b: string): Part[] {
  const x = a.split(/\s+/).filter(Boolean)
  const y = b.split(/\s+/).filter(Boolean)
  const out: Part[] = []
  walk(x, y, (t, i, j) => {
    const s = t === 'add' ? y[j] : x[i]
    const last = out[out.length - 1]
    if (last?.t === t) last.s += ' ' + s
    else out.push({ t, s })
  })
  // 숫자 변경 = 삭제+추가 묶음에서 숫자열이 달라졌거나, 숫자가 통째로 빠지거나 들어간 곳
  // (표기만 바뀐 "0이래요"→"[?0이래요]", 자릿수 쉼표 "1,000"→"1000"은 아님)
  const digits = (s: string) => (s.replace(/(\d),(?=\d{3})/g, '$1').match(/\d+/g) ?? []).join(',')
  for (let k = 0; k < out.length; k++) {
    const p = out[k]
    const q = out[k + 1]
    if (p.t === 'del' && q?.t === 'add') {
      if (digits(p.s) !== digits(q.s)) p.num = q.num = true
    } else if ((p.t === 'del' || p.t === 'add') && /\d/.test(p.s) && out[k - 1]?.t !== 'del') p.num = true
  }
  return out
}

/** "변경 7 · 숫자 1" 용 개수: 바뀐 묶음 수(삭제+추가 붙은 건 1개), 숫자 묶음 수 */
export function diffStats(parts: Part[]) {
  let changes = 0
  let nums = 0
  parts.forEach((p, k) => {
    if (p.t === 'same' || (p.t === 'add' && parts[k - 1]?.t === 'del')) return
    changes++
    if (p.num) nums++
  })
  return { changes, nums }
}

/** 본문 한 단어: 어느 발화(utt)에 속하는지, 원문 확률(p), 교정에서 확정 못 한 단어인지(unsure) */
export type Tok = { s: string; utt: number; p?: number; unsure?: boolean }

/** 원문 단어 (발화 순서, 확률 포함) */
export function rawTokens(utts: Utterance[]): Tok[] {
  return utts.flatMap((u, utt) =>
    (u.words.length ? u.words : [{ text: u.text, p: 1 }]).flatMap((w) => w.text.split(/\s+/).filter(Boolean).map((s) => ({ s, utt, p: w.p }))),
  )
}

/**
 * 교정본을 문단별 단어로 나누고 원문 단어와 LCS로 맞춘다.
 * 맞은 단어는 원문의 발화와 확률을 받고, 바뀐 단어는 바로 앞에서 맞은 발화를 따른다 (문장 클릭 이동, 재생 중 표시용).
 * `[?단어]`는 교정에서 확정하지 못한 단어 → 괄호를 벗기고 unsure.
 */
export function correctedTokens(utts: Utterance[], text: string): Tok[][] {
  const raw = rawTokens(utts)
  const paras = text
    .split(/\n+/)
    .map((p) => (p.match(/\[\?[^\]]*\]|\S+/g) ?? []).map((s) => (s.startsWith('[?') ? { s: s.slice(2, -1).trim(), unsure: true } : { s })))
    .filter((p) => p.length)
  const flat = paras.flat()
  const hit = new Array<number>(flat.length).fill(-1)
  walk(
    raw.map((r) => r.s),
    flat.map((c) => c.s),
    (t, i, j) => {
      if (t === 'same') hit[j] = i
    },
  )
  let k = 0
  let last = 0
  return paras.map((p) =>
    p.map((c) => {
      const r = raw[hit[k++]]
      if (r) last = r.utt
      return { s: c.s, utt: r ? r.utt : last, p: r?.p, unsure: c.unsure }
    }),
  )
}
