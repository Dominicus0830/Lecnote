// Q0 스파이크: Qwen3-ASR(crispasr, Vulkan)로 구간을 120s 창 단위 인식 + 정렬하고 속도/확률/타임스탬프 통계를 출력
// 실행: lecnote-stt-spike <asr.gguf> <aligner.gguf> <media> <시작초> <길이초>
// 환경변수: SPIKE_WIN(창 초, 기본 120), SPIKE_CTX=1(직전 창 끝 200자를 context로), SPIKE_DEV=cpu

use std::process::{Command, Stdio};
use std::time::Instant;

const SR: usize = 16_000;

fn decode(media: &str, ss: &str, t: &str) -> Vec<f32> {
    let out = Command::new("ffmpeg")
        .args(["-v", "error", "-ss", ss, "-t", t, "-i", media, "-vn", "-f", "f32le", "-ar", "16000", "-ac", "1", "pipe:1"])
        .stdout(Stdio::piped())
        .output()
        .expect("ffmpeg 실행 실패");
    assert!(out.status.success(), "ffmpeg 오류");
    out.stdout.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect()
}

/// 창 경계: [start+win-look, start+win] 안에서 RMS가 가장 낮은 20ms 프레임의 시작.
/// look을 창의 절반 이하로 둬서 자르는 지점이 항상 start보다 뒤 → 반드시 끝난다.
fn cut_points(pcm: &[f32], win_s: usize) -> Vec<usize> {
    let (win, frame) = (win_s * SR, SR / 50);
    let look = (30 * SR).min(win / 2);
    let mut cuts = vec![0];
    let mut start = 0;
    while pcm.len() - start > win {
        let lo = start + win - look;
        let best = (lo..start + win - frame)
            .step_by(frame)
            .min_by(|&a, &b| {
                let e = |i: usize| pcm[i..i + frame].iter().map(|x| x * x).sum::<f32>();
                e(a).total_cmp(&e(b))
            })
            .unwrap();
        cuts.push(best);
        start = best;
    }
    cuts.push(pcm.len());
    cuts
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (asr, aligner, media, ss, t) = (&a[1], &a[2], &a[3], &a[4], &a[5]);
    let win_s: usize = std::env::var("SPIKE_WIN").ok().and_then(|v| v.parse().ok()).unwrap_or(120);
    let ctx = std::env::var("SPIKE_CTX").as_deref() == Ok("1");
    if ctx {
        // SAFETY: 스레드를 띄우기 전 main 시작 직후라 다른 스레드가 env를 읽지 않는다 (2024 에디션에서 set_var는 unsafe).
        unsafe { std::env::set_var("CRISPASR_QWEN3_HOTWORDS_AS_CONTEXT", "1") };
    }

    // SPIKE_DEV=cpu: Vulkan 출력이 CPU와 같은지 비교용 (프로세스 전역, 세션 열기 전에)
    if let Ok(dev) = std::env::var("SPIKE_DEV") {
        crispasr::set_gpu_backend(Some(&dev));
    }

    let pcm = decode(media, ss, t);
    let audio_min = pcm.len() as f64 / SR as f64 / 60.0;

    let t0 = Instant::now();
    let sess = crispasr::Session::open(asr).expect("ASR 로드 실패");
    sess.set_autochunk(false, 0).unwrap();
    // 한국어 강의는 초당 토큰이 많지 않지만 넉넉히. 잘림 여부는 아래 통계에서 확인
    sess.set_max_new_tokens_per_second(20.0, 128).unwrap();
    eprintln!("[load] backend={} {:.2}s", sess.backend(), t0.elapsed().as_secs_f64());

    let cuts = cut_points(&pcm, win_s);
    let (mut t_asr, mut t_align) = (0.0, 0.0);
    let (mut n_tok, mut n_neg, mut n_one, mut n_low) = (0usize, 0usize, 0usize, 0usize);
    let (mut n_words, mut n_nonmono, mut prev_end) = (0usize, 0usize, 0.0f64);
    let mut tail = String::new();

    for w in cuts.windows(2) {
        let (s, e) = (w[0], w[1]);
        let off = s as f64 / SR as f64;
        if ctx {
            sess.set_hotwords(&tail, 0.0).unwrap();
        }
        let t1 = Instant::now();
        let segs = sess.transcribe_with_language(&pcm[s..e], Some("ko")).expect("인식 실패");
        t_asr += t1.elapsed().as_secs_f64();

        let text: String = segs.iter().map(|g| g.text.trim()).collect::<Vec<_>>().join(" ");
        for tok in segs.iter().flat_map(|g| &g.tokens) {
            n_tok += 1;
            match tok.confidence {
                c if c < 0.0 => n_neg += 1,
                c if c >= 1.0 => n_one += 1,
                c if c < 0.5 => n_low += 1,
                _ => {}
            }
        }

        let t2 = Instant::now();
        let words = crispasr::align_words(aligner, &text, &pcm[s..e], off, 8).expect("정렬 실패");
        t_align += t2.elapsed().as_secs_f64();
        for wd in &words {
            n_words += 1;
            if wd.start < prev_end - 0.01 || wd.end < wd.start {
                n_nonmono += 1;
            }
            prev_end = wd.end;
        }

        // bench와 같은 형식: [시작ms - 끝ms] 본문 (창 단위)
        println!("[{:>7} - {:>7}] {}", (off * 1000.0) as i64, (e as f64 / SR as f64 * 1000.0) as i64, text);
        eprintln!(
            "[win] {:>6.1}s~{:>6.1}s 글자 {} 단어 {}",
            off, e as f64 / SR as f64, text.chars().count(), words.len()
        );
        tail = text.chars().rev().take(200).collect::<Vec<_>>().into_iter().rev().collect();
    }

    let total = t_asr + t_align;
    eprintln!("[tokens] 전체 {n_tok}, -1(없음) {n_neg}, 1.0 {n_one}, <0.5 {n_low}");
    eprintln!("[align] 단어 {n_words}, 비단조 {n_nonmono}");
    eprintln!(
        "[result] 창 {}개({}s), ctx={ctx}, ASR {:.1}s + 정렬 {:.1}s, 오디오 1분당 {:.2}s, 1시간 환산 {:.1}분",
        cuts.len() - 1, win_s, t_asr, t_align, total / audio_min, total / audio_min
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cut_points_always_advance() {
        // 무음(전부 0)이면 어디든 최소 → 예전엔 start에 머물러 무한 루프
        for win in [10, 30, 60, 120] {
            let pcm = vec![0.0f32; 300 * SR];
            let c = cut_points(&pcm, win);
            assert!(c.windows(2).all(|w| w[1] > w[0]), "win={win}");
            assert_eq!(*c.last().unwrap(), pcm.len());
        }
    }
}
