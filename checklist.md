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
- [ ] 속도 개선안 결정 (정답 텍스트 필요): greedy / turbo / Qwen Q0
