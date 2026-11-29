// 창 폭에 따라 사이드바·오른쪽 패널·옆 창 열을 펼칠지 겹칠지 정하는 순수 함수 (Claude Desktop식 다단 배치)

export const SIDE_W = 264
export const INFO_W = 312
export const MAIN_MIN = 440
export const PANE_W = 400
/** 한 열에 위아래로 쌓는 칸 수 상한. 넘치면 맨 아래 칸의 탭 */
export const MAX_STACK = 3

export type PaneRef = { key: string; stack: boolean }
/** 열 → 칸 → 탭(창). 칸의 탭이 여러 개면 탭으로 겹친다 */
export type Columns<P> = P[][][]

export type Arrangement<P> = {
  /** 사이드바·오른쪽 패널이 본문 옆에 펼쳐지는가 (false면 버튼으로 겹쳐 연다) */
  side: boolean
  info: boolean
  cols: Columns<P>
  /** 옆 창까지 본문 위로 겹친다 (아주 좁은 창) */
  paneOverlay: boolean
}

/**
 * 사용자가 펴 두고 싶은 것(wantSide, wantInfo)과 연 창 목록으로 배치를 정한다.
 * 폭이 모자라면 직접 연 옆 창을 가장 오래 남기도록 이 순서로 양보한다:
 * 옆 창 열 줄이기(넘친 창은 앞 열 아래로 쌓고, 그래도 넘치면 탭) → 오른쪽 패널 겹침 → 사이드바 겹침 → 옆 창 겹침
 */
export function arrange<P extends PaneRef>(width: number, wantSide: boolean, wantInfo: boolean, panes: P[]): Arrangement<P> {
  const cols: Columns<P> = []
  for (const p of panes) {
    if (p.stack && cols.length) cols[cols.length - 1].push([p])
    else cols.push([[p]])
  }
  let n = cols.length
  let side = wantSide
  let info = wantInfo
  let paneOverlay = false
  const need = () => (side ? SIDE_W : 0) + MAIN_MIN + (info ? INFO_W : 0) + n * PANE_W
  while (need() > width) {
    if (n > 1) n--
    else if (info) info = false
    else if (side) side = false
    else {
      paneOverlay = n > 0
      break
    }
  }
  while (cols.length > Math.max(n, 1)) {
    const extra = cols.pop()!
    const last = cols[cols.length - 1]
    for (const g of extra) {
      if (last.length < MAX_STACK) last.push(g)
      else last[last.length - 1].push(...g)
    }
  }
  return { side, info, cols, paneOverlay }
}
