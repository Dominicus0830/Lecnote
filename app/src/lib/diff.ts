// 원문 ↔ 교정본 단어 단위 차이 (LCS). 숫자가 바뀐 곳은 num 표시 → 경고색
export type Part = { t: 'same' | 'del' | 'add'; s: string; num?: boolean }

// ponytail: O(n·m) LCS 표. 슬라이드 하나(수백 단어)라 충분, 수천 단어면 Myers로
export function diffWords(a: string, b: string): Part[] {
  const x = a.split(/\s+/).filter(Boolean)
  const y = b.split(/\s+/).filter(Boolean)
  const n = x.length
  const m = y.length
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  const out: Part[] = []
  const push = (t: Part['t'], s: string) => {
    const last = out[out.length - 1]
    if (last?.t === t) last.s += ' ' + s
    else out.push({ t, s })
  }
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) {
      push('same', x[i++])
      j++
    } else if (i < n && (j === m || L[i + 1][j] >= L[i][j + 1])) push('del', x[i++])
    else push('add', y[j++])
  }
  // 숫자 변경 = 삭제+추가 묶음에서 숫자열이 달라졌거나, 숫자가 통째로 빠지거나 들어간 곳 (표기만 바뀐 "0이래요"→"[?0이래요]"는 아님)
  const digits = (s: string) => (s.match(/\d+/g) ?? []).join(',')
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
