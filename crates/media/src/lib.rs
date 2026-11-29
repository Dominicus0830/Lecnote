// 강의 영상에서 ffmpeg pipe로 저해상도 프레임을 받아 dHash로 슬라이드 변화 지점을 찾고 이미지를 뽑는다

use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};

/// dHash 격자: 가로 17 x 세로 16 픽셀 → 가로 이웃 비교 16x16 = 256비트.
const HW: usize = 17;
const HH: usize = 16;
pub type Hash = [u64; 4];

/// 본문 영역 비율 (x, y, w, h). 웹캠, 상태 바처럼 계속 바뀌는 곳을 빼기 위해 쓴다.
#[derive(Debug, Clone, Copy)]
pub struct Crop {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

/// 같은 슬라이드 판정용 썸네일 한 변 (64x64 흑백 = 4KB, 98분 강의 약 24MB).
const TS: usize = 64;
pub type Thumb = Box<[u8; TS * TS]>;

pub struct Frame {
    /// 이웃 프레임끼리 "움직였나" 빠르게 보는 용도
    pub hash: Hash,
    /// 멈춘 화면이 직전 슬라이드와 같은지(확대/스크롤 허용) 보는 용도
    pub thumb: Thumb,
}

/// 1초(1/fps)마다 프레임 하나. ffmpeg가 crop + 64x64 area 축소까지 해서 프레임당 4KB만 받는다.
pub fn scan_frames(media: &Path, fps: f32, crop: Option<Crop>, range: Option<(f64, f64)>) -> std::io::Result<Vec<Frame>> {
    let mut vf = String::new();
    if let Some(c) = crop {
        vf += &format!("crop=iw*{}:ih*{}:iw*{}:ih*{},", c.w, c.h, c.x, c.y);
    }
    vf += &format!("fps={fps},scale={TS}:{TS}:flags=area,format=gray");

    let mut cmd = Command::new("ffmpeg");
    // CREATE_NO_WINDOW: 콘솔 없는 daemon이 띄우면 실행마다 CMD 창이 열린다
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000);
    cmd.args(["-v", "error"]);
    if let Some((ss, t)) = range {
        cmd.args(["-ss", &ss.to_string(), "-t", &t.to_string()]);
    }
    let mut child = cmd
        .arg("-i")
        .arg(media)
        .args(["-an", "-vf", &vf, "-f", "rawvideo", "pipe:1"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;

    // 원본 해상도 프레임은 ffmpeg 안에서 버려지고, 4KB 썸네일만 pipe로 받는다.
    let mut out = child.stdout.take().expect("piped stdout");
    let mut frames = Vec::new();
    loop {
        let mut thumb: Thumb = Box::new([0u8; TS * TS]);
        if out.read_exact(&mut thumb[..]).is_err() {
            break;
        }
        frames.push(Frame { hash: dhash(&shrink(&thumb)), thumb });
    }
    let status = child.wait()?;
    if !status.success() && frames.is_empty() {
        return Err(std::io::Error::other(format!("ffmpeg 실패: {status}")));
    }
    Ok(frames)
}

/// 64x64 → 17x16 평균 축소 (dHash 입력)
fn shrink(t: &[u8; TS * TS]) -> [u8; HW * HH] {
    let mut o = [0u8; HW * HH];
    for y in 0..HH {
        for x in 0..HW {
            let (y0, y1, x0, x1) = (y * TS / HH, (y + 1) * TS / HH, x * TS / HW, (x + 1) * TS / HW);
            let (mut s, mut n) = (0u32, 0u32);
            for yy in y0..y1 {
                for xx in x0..x1 {
                    s += t[yy * TS + xx] as u32;
                    n += 1;
                }
            }
            o[y * HW + x] = (s / n) as u8;
        }
    }
    o
}

/// 두 썸네일이 같은 장면인지: 확대(0.8~1.25배)와 상하 스크롤(±25%), 좌우 조금을 허용한 최대 상관계수.
/// 필기가 덧칠돼도 바탕이 같으면 높게 나온다. 겹치는 영역이 절반 미만인 변환은 무시.
// ponytail: 전수 탐색 825가지 x 4096픽셀 ≈ 3.4M 연산/비교. 멈춘 지점에서만 부르므로 강의당 1초 안팎.
pub fn similarity(a: &[u8; TS * TS], b: &[u8; TS * TS]) -> f32 {
    let c = TS as f32 / 2.0;
    let mut best = -1.0f32;
    for s in [0.8f32, 0.9, 1.0, 1.12, 1.25] {
        for dy in -16i32..=16 {
            for dx in (-4i32..=4).step_by(2) {
                let (mut n, mut sa, mut sb, mut saa, mut sbb, mut sab) = (0f32, 0f32, 0f32, 0f32, 0f32, 0f32);
                for y in 0..TS {
                    let ay = ((y as f32 - c) / s + c) as i32 - dy;
                    if !(0..TS as i32).contains(&ay) {
                        continue;
                    }
                    for x in 0..TS {
                        let ax = ((x as f32 - c) / s + c) as i32 - dx;
                        if !(0..TS as i32).contains(&ax) {
                            continue;
                        }
                        let (va, vb) = (a[ay as usize * TS + ax as usize] as f32, b[y * TS + x] as f32);
                        n += 1.0;
                        sa += va;
                        sb += vb;
                        saa += va * va;
                        sbb += vb * vb;
                        sab += va * vb;
                    }
                }
                if n < (TS * TS / 2) as f32 {
                    continue;
                }
                let cov = sab - sa * sb / n;
                let var = (saa - sa * sa / n) * (sbb - sb * sb / n);
                if var > 1e-6 {
                    best = best.max(cov / var.sqrt());
                }
            }
        }
    }
    best
}

/// 흑백 이미지(w x h)를 64x64 썸네일로 평균 축소.
pub fn to_thumb(gray: &[u8], w: usize, h: usize) -> Thumb {
    let mut t: Thumb = Box::new([0u8; TS * TS]);
    for y in 0..TS {
        for x in 0..TS {
            let (y0, y1) = (y * h / TS, ((y + 1) * h / TS).max(y * h / TS + 1));
            let (x0, x1) = (x * w / TS, ((x + 1) * w / TS).max(x * w / TS + 1));
            let (mut s, mut n) = (0u32, 0u32);
            for yy in y0..y1.min(h) {
                for xx in x0..x1.min(w) {
                    s += gray[yy * w + xx] as u32;
                    n += 1;
                }
            }
            t[y * TS + x] = if n > 0 { (s / n) as u8 } else { 255 };
        }
    }
    t
}

/// PDF 쪽을 뷰어가 "가로 폭 맞춤"으로 보여 주는 화면들로 자른다. `view_aspect` = 화면 가로/세로.
/// 쪽이 화면보다 짧으면(가로형 슬라이드) 위에 붙이고 아래는 흰 여백 → 창 1개.
/// 길면(세로형 교재) 화면 높이의 절반씩 내려가며 창 여러 개, 마지막 창은 쪽 아래 끝에 맞춘다.
pub fn page_views(gray: &[u8], w: usize, h: usize, view_aspect: f32) -> Vec<Thumb> {
    let vh = (w as f32 / view_aspect).round() as usize;
    if h <= vh {
        let mut canvas = vec![255u8; w * vh];
        canvas[..w * h].copy_from_slice(&gray[..w * h]);
        return vec![to_thumb(&canvas, w, vh)];
    }
    let mut tops: Vec<usize> = (0..h - vh).step_by((vh / 2).max(1)).collect();
    tops.push(h - vh);
    tops.into_iter().map(|y| to_thumb(&gray[y * w..(y + vh) * w], w, vh)).collect()
}

/// 후보 썸네일 중 가장 비슷한 것 (인덱스, 상관계수). 후보 전체를 병렬로 본다.
pub fn best_match(frame: &[u8; TS * TS], cands: &[Thumb]) -> Option<(usize, f32)> {
    use rayon::prelude::*;
    cands
        .par_iter()
        .enumerate()
        .map(|(i, c)| (i, similarity(c, frame)))
        .max_by(|a, b| a.1.total_cmp(&b.1))
}

/// 시각 `t`(초)가 몇 번째 슬라이드 구간에 속하는지. `cuts`는 detect_slides 결과(오름차순, 첫 값 0).
/// 슬라이드 i 구간 = [cuts[i], cuts[i+1]) (PROMPT 3.2 align)
pub fn slide_of(cuts: &[usize], t: f64) -> usize {
    cuts.partition_point(|&c| c as f64 <= t).saturating_sub(1)
}

/// 가로로 이웃한 픽셀 밝기 비교 비트열. 밝기/대비가 조금 바뀌어도 거의 그대로다.
pub fn dhash(px: &[u8; HW * HH]) -> Hash {
    let mut h = [0u64; 4];
    for y in 0..HH {
        for x in 0..HW - 1 {
            let bit = y * (HW - 1) + x;
            if px[y * HW + x] > px[y * HW + x + 1] {
                h[bit / 64] |= 1 << (bit % 64);
            }
        }
    }
    h
}

pub fn hamming(a: &Hash, b: &Hash) -> u32 {
    a.iter().zip(b).map(|(x, y)| (x ^ y).count_ones()).sum()
}

/// 슬라이드 시작 프레임 인덱스들 (첫 값은 항상 0).
///
/// - 앞 프레임과 `thr` 비트 넘게 다르면 "움직임" 프레임.
/// - 움직임 구간이 끝나고 `stable`프레임 연속 멈춘 화면이 직전 슬라이드 기준 화면과 같지 않으면
///   (`same(기준 인덱스, 멈춘 인덱스)`가 false) 움직임 구간의 첫 프레임에서 새 슬라이드를 시작한다.
/// - 필기처럼 조금씩 바뀌는 변화는 움직임으로 안 잡혀서 자르지 않는다.
/// - 손/펜이 잠깐 가렸다 돌아오면 멈춘 화면이 기준과 같아서 자르지 않는다.
/// - 확대/스크롤로 같은 슬라이드를 다시 본 경우는 `same`이 걸러낸다.
pub fn detect_slides(h: &[Hash], thr: u32, stable: usize, same: impl Fn(usize, usize) -> bool) -> Vec<usize> {
    let mut cuts = vec![0];
    if h.is_empty() {
        return cuts;
    }
    let mut base = 0usize;
    let mut i = 1;
    while i < h.len() {
        if hamming(&h[i - 1], &h[i]) <= thr {
            i += 1;
            continue;
        }
        let start = i;
        // 멈출 때까지 진행: 연속 stable프레임이 서로 thr 이하
        let mut j = i;
        let settled = loop {
            if j + stable > h.len() {
                break None;
            }
            if (j + 1..j + stable).all(|k| hamming(&h[k - 1], &h[k]) <= thr) {
                break Some(j);
            }
            j += 1;
        };
        let Some(s) = settled else { break };
        if hamming(&h[base], &h[s]) > thr && !same(base, s) {
            cuts.push(start);
            base = s;
        }
        i = s + 1;
    }
    cuts
}

/// 시각 `t`초의 프레임을 가로 `width`px webp로 저장.
pub fn extract_webp(media: &Path, t: f64, width: u32, out: &Path) -> std::io::Result<()> {
    let mut cmd = Command::new("ffmpeg");
    // CREATE_NO_WINDOW: 콘솔 없는 daemon이 띄우면 실행마다 CMD 창이 열린다
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000);
    let st = cmd
        .args(["-v", "error", "-y", "-ss", &format!("{t:.3}")])
        .arg("-i")
        .arg(media)
        .args(["-frames:v", "1", "-vf", &format!("scale={width}:-2"), "-c:v", "libwebp", "-quality", "85"])
        .arg(out)
        .status()?;
    if st.success() { Ok(()) } else { Err(std::io::Error::other(format!("ffmpeg 추출 실패: {st}"))) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn h(n: u64) -> Hash {
        [n, 0, 0, 0]
    }
    const A: u64 = 0;
    const B: u64 = u64::MAX; // A와 64비트 차이
    const THR: u32 = 10;

    #[test]
    fn dhash_gradient() {
        // 왼쪽이 밝고 오른쪽으로 어두워지면 모든 비트가 1
        let mut px = [0u8; HW * HH];
        for y in 0..HH {
            for x in 0..HW {
                px[y * HW + x] = 255 - (x as u8) * 10;
            }
        }
        assert_eq!(dhash(&px).iter().map(|w| w.count_ones()).sum::<u32>(), 256);
    }

    #[test]
    fn abrupt_change_cuts() {
        let seq: Vec<Hash> = [A, A, A, B, B, B, B].map(h).to_vec();
        assert_eq!(detect_slides(&seq, THR, 2, |_, _| false), vec![0, 3]);
    }

    #[test]
    fn transient_occlusion_ignored() {
        // 손이 stable(2초)보다 짧게 가렸다가 원래 화면으로. stable 이상 머물면 슬라이드로 본다.
        let seq: Vec<Hash> = [A, A, B, A, A, A].map(h).to_vec();
        assert_eq!(detect_slides(&seq, THR, 2, |_, _| false), vec![0]);
    }

    /// 하위 n비트가 1인 해시
    fn ones(n: usize) -> Hash {
        let mut x = [0u64; 4];
        for b in 0..n {
            x[b / 64] |= 1 << (b % 64);
        }
        x
    }

    #[test]
    fn gradual_ink_not_cut() {
        // 필기: 매초 4비트씩 늘어남 → 30초 후 기준과 116비트 차이지만 자르지 않음
        let seq: Vec<Hash> = (0..30).map(|k| ones(k * 4)).collect();
        assert_eq!(detect_slides(&seq, THR, 2, |_, _| false), vec![0]);
    }

    /// 글자 줄처럼 보이는 가짜 슬라이드: seed마다 다른 가로 막대 배치
    fn slide(seed: u32) -> [u8; TS * TS] {
        let mut img = [255u8; TS * TS];
        let mut r = seed.wrapping_mul(2654435761).max(1);
        // 슬라이드마다 글자 크기(줄 간격)가 다르다
        for row in (4..TS - 4).step_by(4 + (seed % 4) as usize) {
            r ^= r << 13;
            r ^= r >> 17;
            r ^= r << 5;
            let (x0, len) = (4 + (r % 10) as usize, 20 + (r >> 8) as usize % 36);
            for y in row..row + 2 {
                for x in x0..(x0 + len).min(TS - 2) {
                    img[y * TS + x] = 20;
                }
            }
        }
        img
    }

    /// 위로 dy픽셀 스크롤 (아래는 흰 여백)
    fn scrolled(img: &[u8; TS * TS], dy: usize) -> [u8; TS * TS] {
        let mut o = [255u8; TS * TS];
        o[..TS * (TS - dy)].copy_from_slice(&img[TS * dy..]);
        o
    }

    #[test]
    fn similarity_tolerates_scroll_not_new_slide() {
        let a = slide(1);
        let (same, diff) = (similarity(&a, &scrolled(&a, 8)), similarity(&a, &slide(2)));
        assert!(same > 0.9, "같은 슬라이드 12% 스크롤: {same}");
        assert!(diff < 0.6, "다른 슬라이드: {diff}");
    }

    #[test]
    fn slide_of_boundaries() {
        let cuts = [0, 10, 25];
        assert_eq!([0.0, 9.99, 10.0, 24.0, 25.0, 999.0].map(|t| slide_of(&cuts, t)), [0, 0, 1, 1, 2, 2]);
    }

    #[test]
    fn page_views_landscape_one_portrait_many() {
        // 16:9 슬라이드는 화면(1.47)보다 납작해서 창 1개. 4:3(1.33)은 화면보다 길어서 위/아래 2개가 된다.
        let land = vec![0u8; 400 * 225];
        assert_eq!(page_views(&land, 400, 225, 1.47).len(), 1);
        assert_eq!(page_views(&vec![0u8; 400 * 300], 400, 300, 1.47).len(), 2);
        // 세로형 400x1000, 화면 높이 272 → 0,136,…,680 + 끝(728)
        let port = vec![0u8; 400 * 1000];
        let v = page_views(&port, 400, 1000, 1.47);
        assert!(v.len() >= 6, "{}", v.len());
    }

    #[test]
    fn best_match_finds_scrolled_page() {
        let pages: Vec<Thumb> = (1..=5).map(|s| Box::new(slide(s))).collect();
        let frame = scrolled(&slide(3), 6);
        assert_eq!(best_match(&frame, &pages).unwrap().0, 2);
    }

    #[test]
    fn scroll_run_cuts_once() {
        // 스크롤: 3초 동안 크게 계속 바뀌다가 멈춤
        let mid1 = [0, u64::MAX, 0, 0];
        let mid2 = [u64::MAX, u64::MAX, 0, 0];
        let end = [u64::MAX, u64::MAX, u64::MAX, 0];
        let seq = vec![h(A), h(A), mid1, mid2, end, end, end];
        assert_eq!(detect_slides(&seq, THR, 2, |_, _| false), vec![0, 2]);
    }
}
