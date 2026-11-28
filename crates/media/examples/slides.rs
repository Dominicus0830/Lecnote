// M3 벤치: 영상 전체를 1fps로 스캔하고 민감도별 슬라이드 수, 선택한 민감도로 슬라이드 webp 추출
// 실행: cargo run -p lecnote-media --release --example slides -- <media> <출력폴더> [thr=18] [stable=3] [sim=0.8]
// 환경변수: SLIDES_CROP="x,y,w,h" (본문 영역 비율, 예: 0.10,0.075,0.79,0.9), SLIDES_NOEXTRACT=1

use lecnote_media::{Crop, Hash, detect_slides, extract_webp, scan_frames, similarity};
use std::{path::Path, time::Instant};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (media, out) = (Path::new(&a[1]), Path::new(&a[2]));
    let thr: u32 = a.get(3).map_or(18, |v| v.parse().unwrap());
    let stable: usize = a.get(4).map_or(3, |v| v.parse().unwrap());
    let sim: f32 = a.get(5).map_or(0.8, |v| v.parse().unwrap());
    let crop = std::env::var("SLIDES_CROP").ok().map(|s| {
        let v: Vec<f32> = s.split(',').map(|x| x.trim().parse().unwrap()).collect();
        Crop { x: v[0], y: v[1], w: v[2], h: v[3] }
    });

    let t = Instant::now();
    let f = scan_frames(media, 1.0, crop, None).expect("스캔 실패");
    let h: Vec<Hash> = f.iter().map(|x| x.hash).collect();
    eprintln!("[scan] {}프레임(초), {:.1}s", f.len(), t.elapsed().as_secs_f64());

    let run = |s: f32| detect_slides(&h, thr, stable, |i, j| similarity(&f[i].thumb, &f[j].thumb) >= s);
    for s in [0.6, 0.7, 0.8, 0.85, 0.9, 0.95] {
        let t = Instant::now();
        let n = run(s).len();
        eprintln!("[sweep] thr={thr} stable={stable} sim={s} → 슬라이드 {n} ({:.2}s)", t.elapsed().as_secs_f64());
    }

    let cuts = run(sim);
    for (n, (s, e)) in cuts.iter().zip(cuts.iter().skip(1).chain([&f.len()])).enumerate() {
        println!("{:04}\t{:02}:{:02}\t{:02}:{:02}", n + 1, s / 60, s % 60, e / 60, e % 60);
    }
    if std::env::var("SLIDES_NOEXTRACT").is_ok() {
        return;
    }
    std::fs::create_dir_all(out).unwrap();
    let t = Instant::now();
    for (n, (s, e)) in cuts.iter().zip(cuts.iter().skip(1).chain([&f.len()])).enumerate() {
        // 슬라이드 끝 직전 프레임: 필기가 가장 많이 쌓인 상태
        let at = (e.saturating_sub(1)).max(*s) as f64;
        extract_webp(media, at, 1280, &out.join(format!("{:04}.webp", n + 1))).expect("추출 실패");
    }
    eprintln!("[extract] {}장, {:.1}s", cuts.len(), t.elapsed().as_secs_f64());
}
