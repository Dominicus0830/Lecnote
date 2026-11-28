# lecnote 체크리스트

마일스톤 정의는 PROMPT.md 8장.

## M0 환경 점검
- [x] Rust (msvc), VS Build Tools 2022, Windows SDK
- [x] Vulkan 드라이버 (RX 9060 XT, API 1.4.359)
- [x] Vulkan SDK 1.4.363.0, CMake 4.4.4, LLVM 23.1.6 (LIBCLANG_PATH), Ninja, FFmpeg 9.1
- [x] Claude Code 2.1.330, Windows 한국어 OCR

## M1 stt
- [x] 워크스페이스 + release 프로필 (lto fat, cu=1, panic abort, target-cpu=native)
- [x] crates/stt: Stt::load / transcribe, 단위 테스트
- [x] Vulkan 릴리스 빌드 성공 (Ninja, 2m06s)
- [x] 모델 ggml-large-v3.bin 준비 (SHA256 HF 일치)
- [x] 10분 샘플 인식, GPU 사용 로그 확인 (Vulkan0, compute 82~97%)
- [x] 1분당 처리 시간 보고: 20.1~20.3s → 1시간 ≈ 20분 (목표 10분 미달)
- [x] Qwen3-ASR Q0 스파이크 → No-go (1시간 26.9분 이상, docs/stt-qwen-design.md 8장)
- [x] turbo q8 측정: beam5 7.0분, greedy 5.3분. 영어 용어 한글 음차(cin→c인)
- [x] large-v3 greedy 측정: 12.2분, beam5 대비 CER 15.1%
- [x] 속도 목표 결정: large-v3 beam5 유지 (정답지 v2 CER 8.33%, 용어 90%, 1시간 약 20분)

## M2 ffmpeg pipe + 용어집 + 저신뢰 토큰
- [x] `decode_pcm`: ffmpeg pipe, wav 파일 생성 없음 (실행 후 .wav 0개 확인)
- [x] 단어별 확률 (BPE 조각 바이트 결합, p = 조각 최솟값), `⟦단어|0.32⟧` 표시
- [x] 저신뢰 목록 출력: 10분 1,084단어 중 101개(<0.5). 알려진 오인식 17개 중 12개 잡음
- [x] 용어집 → initial_prompt 지원. 실측 결과 CER 악화로 기본 끔
- [ ] (나중) 반복 환각 로컬 감지 (13.2-3), 용어집 로컬 치환 (13.2-2)
