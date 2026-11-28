# context notes

결정과 이유를 시간순으로 쌓는다.

## 2026-11-28 M0/M1
- whisper-rs 0.16.0 (repo는 codeberg로 이전됨). feature `vulkan` 사용.
- `flash_attn(true)`: 속도 이득. 대신 DTW 토큰 타임스탬프 못 씀 → 필요해지면 끈다.
- 샘플링: BeamSearch 5 (whisper.cpp 기본값, 정확도 우선 원칙).
- WhisperState는 transcribe 호출마다 생성. 모델 가중치는 WhisperContext에 있어 재로드 없음.
- M1 bench는 PCM을 ffmpeg pipe로 한 번에 받음 (wav 저장 없음). 스트리밍 처리는 M2에서.
- Windows 빌드 함정: whisper.cpp Vulkan의 `vulkan-shaders-gen` ExternalProject가 MSBuild tlog 경로로 MAX_PATH(260) 초과.
  → `.cargo/config.toml`에 `CMAKE_GENERATOR=Ninja` + `target-dir=E:/ct/lecnote`. 생성기 바꿀 땐 `target/release/build/whisper-rs-sys` 폴더 통째로 삭제 (CMakeCache에 VS instance 남음).
- `target-cpu=native`는 `.cargo/config.toml` rustflags로 (Cargo profile에 해당 키 없음).
