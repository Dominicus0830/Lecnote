// M1 벤치: 미디어 파일을 ffmpeg pipe로 디코딩해 인식하고 1분당 처리 시간을 출력
// 실행: cargo run -p lecnote-stt --release --example bench -- <model.bin> <media> [시작초 길이초]

use std::{path::Path, process::{Command, Stdio}, time::Instant};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (model, media) = (&args[1], &args[2]);

    for d in whisper_rs::vulkan::list_devices() {
        eprintln!("[vk] #{} {} vram {}/{} MiB", d.id, d.name, d.vram.free >> 20, d.vram.total >> 20);
    }

    let t = Instant::now();
    // wav 파일을 만들지 않고 stdout pipe로 PCM만 받는다.
    let mut ff = Command::new("ffmpeg");
    ff.args(["-v", "error"]);
    if let [_, _, _, ss, t, ..] = args.as_slice() {
        ff.args(["-ss", ss, "-t", t]); // -i 앞의 -ss는 빠른 seek
    }
    let out = ff
        .args(["-i", media, "-vn", "-f", "f32le", "-ar", "16000", "-ac", "1", "pipe:1"])
        .stdout(Stdio::piped())
        .output()
        .expect("ffmpeg 실행 실패");
    assert!(out.status.success(), "ffmpeg 오류: {}", String::from_utf8_lossy(&out.stderr));
    let pcm = lecnote_stt::pcm_from_f32le(&out.stdout);
    let audio_min = pcm.len() as f64 / 16000.0 / 60.0;
    eprintln!("[decode] {:.1}분 오디오, {:.2}s", audio_min, t.elapsed().as_secs_f64());

    let t = Instant::now();
    let stt = lecnote_stt::Stt::load(Path::new(model), 0).expect("모델 로드 실패");
    eprintln!("[load] {:.2}s", t.elapsed().as_secs_f64());

    let t = Instant::now();
    // 빔 크기 실험용. 기본 5 (whisper.cpp 기본값)
    let beam: i32 = std::env::var("LECNOTE_BEAM").ok().and_then(|v| v.parse().ok()).unwrap_or(5);
    eprintln!("[beam] {beam}");
    let segs = stt
        .transcribe(&pcm, "ko", beam, None, |p| eprint!("\r[stt] {p:3}%"))
        .expect("인식 실패");
    let secs = t.elapsed().as_secs_f64();
    eprintln!();

    // 전체 출력: 모델 A/B 비교와 정답 작성용 기준선
    for s in &segs {
        println!("[{:>7} - {:>7}] {}", s.start_ms, s.end_ms, s.text);
    }
    eprintln!(
        "[result] 세그먼트 {}개, 인식 {:.1}s, 오디오 1분당 {:.2}s, 1시간 환산 {:.1}분",
        segs.len(), secs, secs / audio_min, secs / audio_min // 1분당 초 × 60분 ÷ 60 = 1시간당 분
    );
}
