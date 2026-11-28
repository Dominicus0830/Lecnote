// whisper.cpp(Vulkan)로 16kHz mono f32 PCM을 세그먼트로 바꾸는 음성 인식 래퍼

use std::path::Path;

pub use whisper_rs::WhisperError;
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

#[derive(Debug, Clone)]
pub struct Segment {
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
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
    // 'static 제약: whisper가 C 콜백으로 클로저를 들고 있으므로 빌린 값을 캡처할 수 없다.
    pub fn transcribe(
        &self,
        pcm: &[f32],
        lang: &str,
        beam: i32,
        initial_prompt: Option<&str>,
        on_progress: impl FnMut(i32) + 'static,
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
        state.full(fp, pcm)?;

        state
            .as_iter()
            .map(|s| {
                Ok(Segment {
                    // whisper 타임스탬프 단위는 10ms
                    start_ms: s.start_timestamp() * 10,
                    end_ms: s.end_timestamp() * 10,
                    text: s.to_str_lossy()?.trim().to_owned(),
                })
            })
            .collect()
    }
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
