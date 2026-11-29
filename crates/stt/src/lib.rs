// whisper.cpp(Vulkan)로 16kHz mono f32 PCM을 세그먼트로 바꾸는 음성 인식 래퍼

use std::path::Path;
use std::process::{Command, Stdio};

pub use whisper_rs::WhisperError;
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Word {
    pub text: String,
    /// 단어를 이루는 BPE 토큰 확률의 최솟값. 조각 하나만 틀려도 잡히도록 평균이 아닌 min.
    pub p: f32,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct Segment {
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
    pub words: Vec<Word>,
}

impl Segment {
    /// 저신뢰 단어를 `⟦단어|0.32⟧`로 감싼 본문 (UI/MCP 표시용).
    pub fn marked(&self, threshold: f32) -> String {
        self.words
            .iter()
            .map(|w| if w.p < threshold { format!("⟦{}|{:.2}⟧", w.text, w.p) } else { w.text.clone() })
            .collect::<Vec<_>>()
            .join(" ")
    }
}

/// 모델을 한 번 로드해서 들고 있는 핸들. daemon 생애 동안 1개만 만든다.
pub struct Stt {
    ctx: WhisperContext,
}

impl Stt {
    pub fn load(model: &Path, gpu_device: i32) -> Result<Self, WhisperError> {
        let mut p = WhisperContextParameters::default();
        p.use_gpu(true).flash_attn(true).gpu_device(gpu_device);
        Ok(Self { ctx: WhisperContext::new_with_params(model, p)? })
    }

    /// `pcm`: 16kHz mono f32. `beam`: 1이면 greedy. `on_progress`: 0~100.
    /// `on_segment`: 세그먼트가 확정될 때마다 (시작ms, 본문). 처리 중 화면의 실시간 문장용.
    /// `should_abort`: true를 돌려주면 인식을 멈추고 에러로 끝난다 (작업 취소).
    // 'static 제약: whisper가 C 콜백으로 클로저를 들고 있으므로 빌린 값을 캡처할 수 없다.
    pub fn transcribe(
        &self,
        pcm: &[f32],
        lang: &str,
        beam: i32,
        initial_prompt: Option<&str>,
        on_progress: impl FnMut(i32) + 'static,
        mut on_segment: impl FnMut(i64, String) + 'static,
        mut should_abort: impl FnMut() -> bool + 'static,
    ) -> Result<Vec<Segment>, WhisperError> {
        // state는 호출마다 새로 만든다. 모델 가중치는 ctx에 있어서 재로드 없음.
        let mut state = self.ctx.create_state()?;
        let strategy = if beam <= 1 {
            SamplingStrategy::Greedy { best_of: 1 }
        } else {
            SamplingStrategy::BeamSearch { beam_size: beam, patience: -1.0 }
        };
        let mut fp = FullParams::new(strategy);
        fp.set_language(Some(lang));
        if let Some(p) = initial_prompt {
            fp.set_initial_prompt(p);
        }
        fp.set_n_threads(std::thread::available_parallelism().map_or(4, |n| n.get() as i32));
        fp.set_print_progress(false);
        fp.set_print_realtime(false);
        fp.set_print_timestamps(false);
        fp.set_print_special(false);
        fp.set_progress_callback_safe(on_progress);
        // whisper-rs 0.16의 set_abort_callback_safe는 이중 Box 포인터를 구체 클로저 타입으로 읽어(UB) 인식 시작 즉시 죽는다.
        // 그래서 직접 트램펄린을 둔다. 클로저는 이 함수의 스택에 있고 state.full()이 끝날 때까지 살아 있다
        unsafe extern "C" fn abort_tramp(ud: *mut std::ffi::c_void) -> bool {
            // SAFETY: ud는 아래에서 넘긴 &mut &mut dyn FnMut() -> bool, full() 동안만 쓰인다
            let f = unsafe { &mut *(ud as *mut &mut dyn FnMut() -> bool) };
            f()
        }
        let mut abort_fn: &mut dyn FnMut() -> bool = &mut should_abort;
        // SAFETY: 포인터는 state.full() 반환 전까지 유효 (같은 스코프)
        unsafe {
            fp.set_abort_callback(Some(abort_tramp));
            fp.set_abort_callback_user_data(&mut abort_fn as *mut &mut dyn FnMut() -> bool as *mut std::ffi::c_void);
        }
        fp.set_segment_callback_safe_lossy(move |d: whisper_rs::SegmentCallbackData| {
            on_segment(d.start_timestamp * 10, d.text.trim().to_owned())
        });
        state.full(fp, pcm)?;

        let eot = self.ctx.token_eot();
        state
            .as_iter()
            .map(|s| {
                // eot 이상 id는 특수 토큰(타임스탬프, 언어 태그 등)이라 단어에서 뺀다.
                let toks: Vec<(Vec<u8>, f32)> = (0..s.n_tokens())
                    .filter_map(|i| s.get_token(i))
                    .filter(|t| t.token_id() < eot)
                    .map(|t| Ok((t.to_bytes()?.to_vec(), t.token_probability())))
                    .collect::<Result<_, WhisperError>>()?;
                Ok(Segment {
                    // whisper 타임스탬프 단위는 10ms
                    start_ms: s.start_timestamp() * 10,
                    end_ms: s.end_timestamp() * 10,
                    text: s.to_str_lossy()?.trim().to_owned(),
                    words: group_words(&toks),
                })
            })
            .collect()
    }
}

/// BPE 토큰(바이트, 확률)을 단어로 묶는다. 공백으로 시작하는 토큰이 새 단어.
/// 한국어는 한 글자의 UTF-8 바이트가 토큰 경계에서 잘리므로 문자열이 아닌 바이트로 모은다.
fn group_words(toks: &[(Vec<u8>, f32)]) -> Vec<Word> {
    let mut words: Vec<(Vec<u8>, f32)> = Vec::new();
    for (b, p) in toks {
        match words.last_mut() {
            Some((wb, wp)) if !b.starts_with(b" ") => {
                wb.extend_from_slice(b);
                *wp = wp.min(*p);
            }
            _ => words.push((b.clone(), *p)),
        }
    }
    words
        .into_iter()
        .map(|(b, p)| Word { text: String::from_utf8_lossy(&b).trim().to_owned(), p })
        .filter(|w| !w.text.is_empty())
        .collect()
}

/// 미디어 파일의 오디오를 ffmpeg pipe로 16kHz mono f32 PCM으로 받는다. 중간 wav 파일 없음.
/// `range`: (시작초, 길이초). 1시간 = 약 230MB 메모리 (whisper가 전체 버퍼를 한 번에 받으므로 스트리밍 이득 없음).
pub fn decode_pcm(media: &Path, range: Option<(f64, f64)>) -> std::io::Result<Vec<f32>> {
    let mut ff = Command::new("ffmpeg");
    // CREATE_NO_WINDOW: 콘솔 없는 daemon이 띄우면 실행마다 CMD 창이 열린다
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut ff, 0x0800_0000);
    ff.args(["-v", "error"]);
    if let Some((ss, t)) = range {
        ff.args(["-ss", &ss.to_string(), "-t", &t.to_string()]); // -i 앞의 -ss는 빠른 seek
    }
    let out = ff
        .arg("-i")
        .arg(media)
        .args(["-vn", "-f", "f32le", "-ar", "16000", "-ac", "1", "pipe:1"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()?;
    if !out.status.success() {
        return Err(std::io::Error::other(format!("ffmpeg: {}", String::from_utf8_lossy(&out.stderr).trim())));
    }
    Ok(pcm_from_f32le(&out.stdout))
}

/// 과목 용어집(.txt, 한 줄에 용어 하나, `#` 주석)을 whisper initial_prompt 문자열로.
/// whisper.cpp는 프롬프트가 n_text_ctx/2(224토큰)를 넘으면 앞을 잘라낸다 → 중요한 용어를 뒤에 둔다.
pub fn glossary_prompt(txt: &str) -> String {
    txt.lines()
        .map(|l| l.split(" #").next().unwrap_or("").trim()) // "용어  # claude" 같은 줄 끝 주석 제거
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .collect::<Vec<_>>()
        .join(", ")
}

/// ffmpeg `-f f32le` 출력 바이트를 f32 샘플로. 끝에 남는 1~3바이트는 버린다.
pub fn pcm_from_f32le(bytes: &[u8]) -> Vec<f32> {
    bytes
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .collect()
}

/// 글자 오류율. 공백과 문장부호를 지우고 글자 단위 편집거리 / 정답 길이.
// ponytail: O(n·m) DP 한 줄짜리. 10분(약 3천 자)이면 충분, 1시간 이상 비교면 구간별로 나눠 호출.
pub fn cer(reference: &str, hypothesis: &str) -> f64 {
    let norm = |s: &str| -> Vec<char> { s.chars().filter(|c| c.is_alphanumeric()).collect() };
    let (r, h) = (norm(reference), norm(hypothesis));
    if r.is_empty() {
        return if h.is_empty() { 0.0 } else { 1.0 };
    }
    let mut prev: Vec<usize> = (0..=h.len()).collect();
    for (i, rc) in r.iter().enumerate() {
        let mut cur = vec![i + 1; h.len() + 1];
        for (j, hc) in h.iter().enumerate() {
            cur[j + 1] = (prev[j] + (rc != hc) as usize).min(prev[j + 1] + 1).min(cur[j] + 1);
        }
        prev = cur;
    }
    prev[h.len()] as f64 / r.len() as f64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_join_split_utf8_and_take_min_p() {
        // "분모" = EB B6 84 EB AA A8. 두 번째 글자를 토큰 경계에서 자른다.
        let toks = vec![
            (b" \xEB\xB6\x84\xEB".to_vec(), 0.9),
            (b"\xAA\xA8".to_vec(), 0.3),
            (b" cin".to_vec(), 0.8),
        ];
        assert_eq!(
            group_words(&toks),
            vec![Word { text: "분모".into(), p: 0.3 }, Word { text: "cin".into(), p: 0.8 }]
        );
    }

    #[test]
    fn marked_wraps_only_low_words() {
        let s = Segment {
            start_ms: 0,
            end_ms: 0,
            text: String::new(),
            words: vec![Word { text: "cin으로".into(), p: 0.9 }, Word { text: "divided".into(), p: 0.32 }],
        };
        assert_eq!(s.marked(0.5), "cin으로 ⟦divided|0.32⟧");
    }

    #[test]
    fn glossary_skips_comments_and_blanks() {
        assert_eq!(glossary_prompt("# C++\ncin\n\n  cout \ntypecasting  # claude\n"), "cin, cout, typecasting");
    }

    #[test]
    fn cer_ignores_space_and_punct() {
        assert_eq!(cer("분모가 0이 아니면.", "분모가0이아니면"), 0.0);
        assert_eq!(cer("abcd", "abxd"), 0.25); // 치환 1
        assert_eq!(cer("abcd", "abd"), 0.25); // 삭제 1
        assert_eq!(cer("", ""), 0.0);
    }

    #[test]
    fn f32le_roundtrip_drops_tail() {
        let mut bytes: Vec<u8> = [0.5f32, -1.0].iter().flat_map(|f| f.to_le_bytes()).collect();
        bytes.push(0xFF);
        assert_eq!(pcm_from_f32le(&bytes), vec![0.5, -1.0]);
    }
}
