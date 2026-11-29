// STT 벤치: 미디어를 ffmpeg pipe로 디코딩해 인식하고 속도와 저신뢰 단어 목록을 출력
// 실행: cargo run -p lecnote-stt --release --example bench -- <model.bin> <media> [시작초 길이초]
// 환경변수: LECNOTE_BEAM(기본 5), LECNOTE_GLOSSARY(용어집 .txt), LECNOTE_LOWP(저신뢰 기준, 기본 0.5)

use std::{path::Path, time::Instant};

fn env<T: std::str::FromStr>(k: &str, d: T) -> T {
    std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (model, media) = (&args[1], &args[2]);
    let range = match args.as_slice() {
        [_, _, _, ss, t, ..] => Some((ss.parse().unwrap(), t.parse().unwrap())),
        _ => None,
    };
    let (beam, lowp): (i32, f32) = (env("LECNOTE_BEAM", 5), env("LECNOTE_LOWP", 0.5));
    let prompt = std::env::var("LECNOTE_GLOSSARY")
        .ok()
        .map(|p| lecnote_stt::glossary_prompt(&std::fs::read_to_string(p).expect("용어집 읽기 실패")));

    for d in whisper_rs::vulkan::list_devices() {
        eprintln!("[vk] #{} {} vram {}/{} MiB", d.id, d.name, d.vram.free >> 20, d.vram.total >> 20);
    }

    let t = Instant::now();
    let pcm = lecnote_stt::decode_pcm(Path::new(media), range).expect("디코딩 실패");
    let audio_min = pcm.len() as f64 / 16000.0 / 60.0;
    eprintln!("[decode] {:.1}분 오디오, {:.2}s (pipe, 파일 저장 없음)", audio_min, t.elapsed().as_secs_f64());

    let t = Instant::now();
    let stt = lecnote_stt::Stt::load(Path::new(model), 0).expect("모델 로드 실패");
    eprintln!("[load] {:.2}s", t.elapsed().as_secs_f64());

    eprintln!("[beam] {beam} [glossary] {}", prompt.as_deref().map_or("없음".into(), |p| format!("{}자", p.chars().count())));
    let t = Instant::now();
    let segs = stt
        .transcribe(&pcm, "ko", beam, prompt.as_deref(), |p| eprint!("\r[stt] {p:3}%"), |_, _| {}, || false)
        .expect("인식 실패");
    let secs = t.elapsed().as_secs_f64();
    eprintln!();

    // stdout: cer 예제와 정답지가 읽는 형식 [시작ms - 끝ms] 본문
    let off = range.map_or(0.0, |r| r.0);
    let (mut n_words, mut n_low) = (0, 0);
    for s in &segs {
        println!("[{:>7} - {:>7}] {}", s.start_ms, s.end_ms, s.text);
        n_words += s.words.len();
        for w in s.words.iter().filter(|w| w.p < lowp) {
            n_low += 1;
            let at = off + s.start_ms as f64 / 1000.0;
            eprintln!("[low] {:02}:{:02} {:.2} {}  | {}", at as i64 / 60, at as i64 % 60, w.p, w.text, s.marked(lowp));
        }
    }
    eprintln!(
        "[result] 세그먼트 {}개, 단어 {n_words}, 저신뢰(<{lowp}) {n_low}, 인식 {:.1}s, 오디오 1분당 {:.2}s, 1시간 환산 {:.1}분",
        segs.len(), secs, secs / audio_min, secs / audio_min // 1분당 초 × 60분 ÷ 60 = 1시간당 분
    );
}
