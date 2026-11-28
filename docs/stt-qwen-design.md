# STT를 Qwen3-ASR로 전환하는 설계 (v2, 반대 검토 반영)

상태: **No-go (2026-11-28 Q0 실측).** large-v3 유지. 결과는 맨 아래 8장.
근거 인용은 CrispASR upstream v0.8.55 소스 (`src/` 아래 파일:줄). 하위 에이전트가 읽은 것이라 Q0에서 재확인.

## 0. 순서 (검토에서 바뀐 것)

1. **M1 large-v3 기준선 먼저.** 이미 1시간을 10분 안에 처리하면 속도 때문에 바꿀 이유가 사라지고, 정확도만 남는다.
2. 그 다음 Q0 스파이크. 실패하면 large-v3 유지, turbo q8_0 재평가.

## 1. 목표와 비목표

- 목표: 한국어 정확도를 유지하거나 올리면서 더 가볍고 빠른 STT. 후보는 Qwen3-ASR-1.7B Q8_0 (2.19GB).
- 비목표: Q0 전에 whisper 경로를 지우는 것.
- 판단 기준: 정확도 > 토큰 > 속도 > 편의 (PROMPT 2장).

## 2. 확인한 사실

| 항목 | 사실 | 설계 영향 |
|---|---|---|
| 런타임 | `crispasr` `Session::open`이 GGUF 메타데이터로 백엔드 선택. whisper `.bin`도 매직(`lmgg`/`ggjt`)으로 연다 (`crispasr_c_api.cpp:4743`) | 한 런타임으로 A/B 가능. 단 crispasr 안의 whisper ≠ whisper-rs 빌드 |
| 소스 | crates.io 패키지에 C++ 소스 없음 (`crispasr-sys build.rs:351-364`) | git rev 고정 |
| Vulkan | `vulkan` feature → `-DGGML_VULKAN=ON` | M1의 Ninja/짧은 target-dir 재사용 |
| autochunk | Session 기본 30s autochunk (`:5847-5882`) | 우리가 창을 자르므로 `set_autochunk(false, 0)` 필수 |
| 출력 길이 | qwen3 max_new 기본 512 (`:7505`) | `set_max_new_tokens_per_second`로 창 길이에 비례 |
| 긴 창 | 인코더는 창 단위 attention, 디코더 `llm_max_pos=65536` (`qwen3_asr.cpp:96,112,871`). 120s ≈ 오디오 토큰 1,560개 | 90~120s 창은 구조상 안전 (속도는 미실측) |
| aligner | 120s 초과 시 고정 120s로 자르고 단어를 index 비율로 분배 (`crispasr_aligner.cpp:265,368`). 공식 구현 상한 180s | 창 ≤ 120s면 이 분배 경로를 안 탐 |
| aligner 선택 | 파일명에 `forced-aligner`/`qwen3-fa`가 있어야 qwen 경로 (래퍼 `lib.rs:3373`) | 파일명 바꾸면 조용히 canary-ctc로 감 → 로드 시 검사 |
| 확률 | qwen3는 토큰별 softmax 확률을 냄. 없으면 -1 (`:7613`). 단어 p = 토큰 평균, 토큰 없는 단어는 1.0 채움 (`:2825-2827`) | 단어 p는 우리가 토큰에서 직접 계산 |
| 용어집 | qwen에서 `set_hotwords` = system 프롬프트 주입 ("may appear…", `qwen3_prompt.h:28`). boost 무시 | initial_prompt와 같은 계열. 새어 나옴 위험 동일 |
| 맥락 모드 | `CRISPASR_QWEN3_HOTWORDS_AS_CONTEXT=1`이면 원문 그대로 context로. transcribe마다 getenv (`:7443-7448`), 길이 상한 없음 | 창마다 `set_hotwords(용어집 + 직전 창 끝 200자)` 가능 |
| 진행률 | `transcribe_chunked_with_progress` 콜백은 Parakeet만 | 우리 창 루프에서 계산 |
| RDNA4 | upstream에 RDNA4 coopmat2 flash-attn 출력 깨짐 보고 (Linux RADV, TTS) | Q0에서 CPU/Vulkan, FA on/off 출력 일치 확인 |

## 3. 파이프라인

```
ffmpeg f32le pipe → PCM (메모리)
  → 창: 90~120s. 120s 지점 앞 30s 구간에서 가장 조용한 20ms(RMS)에서 자름. 마지막 창은 남은 길이
  → 창마다:
       set_hotwords(용어집 + 직전 창 텍스트 끝 200자)      # 맥락 모드, Q0에서 켬/끔 비교
       transcribe(pcm_win, "ko")   autochunk off, max_new = 초당 비율
       → 텍스트 + tokens[].confidence
       align_words(aligner, text, pcm_win, t_offset=창 시작)  # 창 ≤120s라 한 번에
       → 단어 [start,end]. 토큰 p를 단어에 매핑
       단어 → 세그먼트: 문장부호 또는 0.6s 이상 쉼, 최대 30s
       progress = 처리한 오디오 초 / 전체 초
  → Vec<Segment>
```

- 창 길이 결정 이유: 30s는 맥락 단절이 4배, 300s는 aligner 비례 분배와 512 토큰 잘림에 걸린다. 120s가 두 제약 사이의 최대.
- 겹침(overlap)과 중복 제거는 하지 않는다. 무음 지점 절단으로 충분한지 Q0에서 경계 ±2s를 확인한다.
- 진행률과 실시간 미리보기는 창 루프 하나로 해결한다. 별도 콜백 구조는 만들지 않는다.
- 모델 2개(ASR + aligner)는 daemon 생애 동안 1회 로드.

## 4. stt 크레이트 API

```rust
pub struct Word { pub start_ms: i64, pub end_ms: i64, pub text: String, pub token_p: Vec<f32> }
pub struct Segment { pub start_ms: i64, pub end_ms: i64, pub text: String, pub words: Vec<Word> }

impl Word {
    /// 저신뢰 판정용. 토큰 확률이 없으면(-1 또는 빈 배열) None → review=full.
    pub fn p_min(&self) -> Option<f32>;
    pub fn p_mean(&self) -> Option<f32>;
}

impl Stt {
    pub fn load(asr: &Path, aligner: Option<&Path>) -> Result<Self>;   // whisper면 aligner=None
    pub fn transcribe(&self, pcm: &[f32], lang: &str, glossary: &[String],
                      on_progress: impl FnMut(f32, &[Segment])) -> Result<Vec<Segment>>;
}
```

- 토큰 확률 배열을 그대로 저장한다. 기본 판정은 `p_min` (보수적: 더 많이 표시 → Claude가 더 본다). min/mean 선택과 임계값(whisper용 0.5를 그대로 쓰지 않음)은 M14 평가에서 recall과 표시 비율로 정한다.
- 트레이트나 백엔드 enum은 만들지 않는다. 모델 파일이 백엔드를 정한다.
- `on_progress`가 새 세그먼트 조각을 같이 넘겨서 UI "최근 5줄"에 쓴다.

## 5. 단계별 계획

| 단계 | 내용 | 완료 기준 (직접 실행) |
|---|---|---|
| M1 | 지금 whisper-rs large-v3로 10분 샘플 실측 | 1분당 처리 시간, GPU 로그. 이 출력이 A/B 기준선 |
| Q0-a 빌드 | `crates/stt` 옆 예제 하나에 crispasr git rev 고정 + vulkan 빌드 | Windows Vulkan 빌드 성공, 절차를 context-notes에 기록 |
| Q0-b 정합성 | 같은 10s 클립을 CPU / Vulkan FA on / Vulkan FA off로 | 세 출력 텍스트 동일 (다르면 FA off 고정 또는 No-go) |
| Q0-c 실측 | 10분 샘플, 120s 창, 맥락 모드 켬/끔 | 512 잘림 없음, 단어 타임스탬프 단조 증가, 1분당 처리 시간 |
| Q0-d 정확도 | 사용자가 만든 정답 ≥10분과 비교 | 아래 Go 조건 |
| Q1 전환 | `crates/stt` 내부를 crispasr로, 4장 API | 단위 테스트: 창 자르기, 세그먼트 끊기, p 계산(-1→None) |
| Q2 정리 | crispasr whisper로도 whisper-rs와 같은 CER이면 whisper-rs 제거 | 빌드 1회, 의존성 1개 감소 |

### Go 조건 (전부 만족)

1. 정답 ≥10분, 정규화 고정(공백, 문장부호 제거. 숫자 표기는 한글/아라비아 통일 규칙 하나). 같은 구간의 오류 수를 쌍으로 비교해 Qwen이 **확실히 적다**. 차이가 잡음 수준이면 현상 유지
2. 용어 목록 기반 정확도가 large-v3 이상
3. 저신뢰 표시가 실제 오류를 잡는 비율(recall)이 large-v3 이상
4. 1시간 처리 10분 이내
5. Q0-b 정합성 통과, 빌드 재현 가능

동률이면 바꾸지 않는다. 런타임 교체 비용이 있기 때문이다.

### No-go면

- large-v3 유지. turbo q8_0을 같은 기준으로 평가 (코드 변경 0).
- 대안 메모: Qwen을 저신뢰 구간에만 second opinion으로 돌리는 방식. aligner가 필요 없다. 필요해지면 그때 설계.

## 6. 다른 마일스톤 영향

- M2 저신뢰: `Word.p_min()`. 표시 형태 `⟦단어|0.32⟧` 유지.
- M2 용어집: qwen은 프롬프트 주입. 새어 나오면 로컬 치환(13.2)만 쓴다.
- M5 캐시 키: `blake3(입력 + 모델 해시 + aligner 해시 + 창 설정 + 용어집 + 맥락 모드)`.
- M13 무음 경계: 단어 타임스탬프 간격으로 계산.
- M14 평가: 모델 선택, p_min/p_mean, 임계값도 평가 대상.

## 7. 리스크

| 리스크 | 대응 |
|---|---|
| crispasr 1인 메인테이너, 빠른 버전업 | git rev 고정, 업그레이드는 평가 세트 통과 후 |
| RDNA4 Vulkan 출력 깨짐 | Q0-b |
| 맥락 모드에서 오인식 전파 | Q0-c 켬/끔 비교. 나쁘면 용어집만 |
| `HOTWORDS_AS_CONTEXT`는 프로세스 전역 env | daemon은 GPU 작업 1개씩이라 문제없음. daemon 시작 시 한 번 설정 |
| aligner 파일명 실수로 다른 경로 | 로드 시 파일명 검사, 아니면 에러 |
| 창 경계 단어 손실 | 무음 절단, Q0에서 경계 육안 확인 |
| 10분 정답으로도 차이가 작음 | "동률이면 유지" 규칙 |

## 8. Q0 실측 결과 (2026-11-28, RX 9060 XT 8GB, Lecture_05 10:00~)

crispasr v0.8.55 (rev 0e591b2), qwen3-asr-1.7b-q8_0 + forced-aligner-0.6b-q8_0, Vulkan.

| 항목 | 결과 | Go 조건 |
|---|---|---|
| 빌드 | 성공. 단 vcvars64 환경 필요 (crispasr-sys가 cmake를 직접 호출), DLL 6개를 exe 옆에 배포해야 함 | 5 통과 (절차 필요) |
| CPU vs Vulkan 출력 | 60s 클립 글자 단위 동일 (CER 0.00%) | 5 통과 |
| 토큰 확률 | 실제 값 나옴. 10분 2,713토큰 중 -1은 0개, 1.0은 5개, <0.5는 56개 | 3 판단 가능 |
| 단어 타임스탬프 | 10분 2,821단어 비단조 0개 | 통과 |
| 속도 (1시간 환산) | 120s 창 74.9분 / 60s 창 50.8분 / 30s 창 30.1분 / 30s + FUSED_QKV 26.9분 | **4 실패** (large-v3 beam5 20.1분보다도 느림) |
| GPU 효율 | compute 97%인데 CPU 대비 15%만 빠름 (60s: Vulkan 44s, CPU 52s) | – |
| 창 경계 | 30s 창은 60s 창 대비 텍스트 18% 달라짐 | 맥락 단절 실측됨 |
| 용어 | dividend/divisor는 whisper보다 정확. 그러나 cout→"쓰여서로", int main→"인티베인", 영어 용어를 한글 음차 | 2 불리 |

이유 추정: 오디오 인코더 기본이 전체 길이 O(T²) attention (upstream PERFORMANCE.md "Long-form single-pass"),
AMD Vulkan 커널 효율. 검토 에이전트의 "인코더는 창 단위 attention" 주장은 upstream 문서와 어긋났음.

결론: No-go. large-v3 유지. crates/stt-spike는 재평가용으로 남기되 기본 빌드에서 제외.
