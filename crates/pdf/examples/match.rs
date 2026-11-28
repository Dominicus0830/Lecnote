// M4 벤치: 영상 슬라이드(M3)마다 첨부 PDF들 중 가장 비슷한 쪽을 찾아 출력
// 실행: cargo run -p lecnote-pdf --release --example match -- <media> <pdfium_dll_dir> <a.pdf> [b.pdf ...]
// 환경변수: SLIDES_CROP="x,y,w,h", VIEW_ASPECT(본문 영역 가로/세로 픽셀비, 기본 1.4656)

use lecnote_media::{Crop, Hash, Thumb, best_match, detect_slides, page_views, scan_frames, similarity};
use std::{path::Path, time::Instant};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (media, dll) = (Path::new(&a[1]), Path::new(&a[2]));
    let aspect: f32 = std::env::var("VIEW_ASPECT").ok().and_then(|v| v.parse().ok()).unwrap_or(1.4656);
    let crop = std::env::var("SLIDES_CROP").ok().map(|s| {
        let v: Vec<f32> = s.split(',').map(|x| x.trim().parse().unwrap()).collect();
        Crop { x: v[0], y: v[1], w: v[2], h: v[3] }
    });

    lecnote_pdf::init(dll).expect("pdfium 로드 실패");
    let t = Instant::now();
    // 후보: (pdf 이름, 쪽 번호 1부터, 창 번호, 썸네일, 쪽 텍스트 첫 줄)
    let mut label: Vec<(String, usize, usize, String)> = Vec::new();
    let mut cands: Vec<Thumb> = Vec::new();
    for p in &a[3..] {
        let name = Path::new(p).file_name().unwrap().to_string_lossy().into_owned();
        let pages = lecnote_pdf::load(Path::new(p), 512).expect("PDF 열기 실패");
        for (i, pg) in pages.iter().enumerate() {
            let head: String = pg.text.lines().map(str::trim).filter(|l| !l.is_empty()).take(2).collect::<Vec<_>>().join(" / ");
            for (v, th) in page_views(&pg.gray, pg.w, pg.h, aspect).into_iter().enumerate() {
                label.push((name.clone(), i + 1, v, head.chars().take(60).collect()));
                cands.push(th);
            }
        }
        eprintln!("[pdf] {name}: {}쪽", pages.len());
    }
    eprintln!("[pdf] 후보 화면 {}개, {:.1}s", cands.len(), t.elapsed().as_secs_f64());

    let t = Instant::now();
    let f = scan_frames(media, 1.0, crop, None).expect("스캔 실패");
    let h: Vec<Hash> = f.iter().map(|x| x.hash).collect();
    let cuts = detect_slides(&h, 18, 3, |i, j| similarity(&f[i].thumb, &f[j].thumb) >= 0.8);
    eprintln!("[scan] {}초, 슬라이드 {}장, {:.1}s", f.len(), cuts.len(), t.elapsed().as_secs_f64());

    let t = Instant::now();
    for (n, (s, e)) in cuts.iter().zip(cuts.iter().skip(1).chain([&f.len()])).enumerate() {
        let at = e.saturating_sub(1).max(*s);
        let (bi, score) = best_match(&f[at].thumb, &cands).unwrap();
        let (pdf, page, view, head) = &label[bi];
        println!("{:03}\t{:02}:{:02}\t{score:.3}\t{pdf}\tp{page}\tv{view}\t{head}", n + 1, s / 60, s % 60);
    }
    eprintln!("[match] {:.1}s", t.elapsed().as_secs_f64());
}
