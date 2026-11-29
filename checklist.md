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

## M3 media 슬라이드 감지
- [x] crates/media: ffmpeg pipe 1fps 64x64 흑백 → dHash(움직임) + 썸네일(같은 슬라이드 판정)
- [x] 변화점: 움직임 구간 → 멈춤(stable초) → 직전 슬라이드와 확대·스크롤 허용 상관계수 < sim 이면 컷
- [x] 민감도 조절: thr(움직임 비트), stable(초), sim(같은 슬라이드 기준), crop(본문 영역)
- [x] 1280px webp 추출 (슬라이드 끝 직전 프레임 = 필기 최대)
- [x] 검증: 슬라이드 구간 10:00~20:00 정답 7장 = 감지 7장 (경계 오차 1~3초). 98분 전체 81장, 스캔 115s
- [ ] 교재 스크롤 구간은 정답이 애매함 (약 9개 vs 감지 12개). M4 PDF 매칭으로 묶기
- [ ] (나중) crop 자동 감지 (웹캠·상태 바처럼 계속 바뀌는 영역), 추출 병렬화 (81장 순차 약 50s)

## M4 pdf + align
- [x] pdfium 8125 (vendor/pdfium, SHA256 확인), crates/pdf: 쪽 렌더링(흑백) + 텍스트, 전역 바인딩 1회
- [x] page_views: 가로 폭 맞춤 화면 창(가로형 1개, 세로형 절반씩 겹쳐 여러 개) → 64x64
- [x] best_match: 후보 2,346개 전수 비교 (rayon), 81장 205s
- [x] slide_of: 발화 시각 → 슬라이드 구간 [t_i, t_{i+1})
- [x] 정확도 (81장 육안 확인): 강의자료 38/39 (97%), 교재 4/16 (25%), 비PDF 화면 0.6 미만 21/24
- [ ] 교재 매칭: OCR 텍스트 ↔ 쪽 텍스트 대조 (M11 Windows OCR 이후), 직전 확정 쪽 근처 우선
- [ ] 매칭 없음 기준 0.6을 daemon 설정값으로
- [ ] 매칭 속도: 205s는 GPU STT(약 33분)와 병렬이면 숨겨짐. 필요하면 dHash 사전 필터

## M5 daemon
- [x] crates/core: 데이터 폴더(LECNOTE_HOME / %APPDATA%\lecnote), SQLite WAL(lectures, jobs, segments, slides), blake3 캐시
- [x] 같은 파일(해시)은 같은 강의 → 캐시 재사용. 동시 열기 BUSY 재시도 (테스트 8스레드)
- [x] crates/daemon: 작업 큐(작업 스레드 1개 = GPU 동시 1개), 모델 1회 로드, STT ∥ 슬라이드 → 매칭 → 정렬 → DB
- [x] HTTP 127.0.0.1:랜덤포트, Bearer 토큰(OS 난수), daemon.json에 port/token/pid
- [x] API: POST /jobs, GET /jobs/{id}, GET /jobs/{id}/events (SSE), GET /lectures/{id}
- [x] E2E (3분 구간): 처음 63.1s / 그대로 0.6s(전부 캐시) / sim만 변경 6.8s(STT 캐시, 슬라이드·매칭만 재실행). 토큰 없으면 401
- [ ] 작업 취소, daemon 자동 종료, 7장 나머지 테이블

## M6 mcp
- [x] daemon API: /lectures, outline, slides(최대 5장, ⟦단어|p⟧, review=full), slide image, correction(edits만), glossary
- [x] core: corrections 테이블(버전, 원문 보존), apply_edits(at 근처, ⟦⟧ 제거, 숫자 변경 경고)
- [x] crates/mcp (rmcp 3.12 stdio): 도구 9개 + correct_lecture 프롬프트, LECNOTE_SCOPE 범위 강제, daemon 자동 실행(분리 프로세스, stdio null)
- [x] Claude Code headless(`claude -p "/mcp__lecnote__correct_lecture 1"`, --strict-mcp-config, mcp 도구만 허용)로 7/7장 교정
- [x] 효과: 정답지 CER 8.33% → 5.79%. 79s, 출력 토큰 10.3k
- [x] 발견·수정: 프롬프트 인자는 문자열, reason null 허용, 용어집 요청 내 중복
- [ ] 목차 제목 휴리스틱 개선 (M7에서 이어서)

## M7 UI 골격
- [x] app/: Vite 8 + React 19 + TS 7 + Tailwind 4 + shadcn(radix) + Tauri 2.12, 폰트 Pretendard/JetBrains Mono 번들
- [x] 디자인 토큰(design-research C) 적용, shadcn 기본값 정리 (transition-all, 3px 링, 알약, blur, Geist 제거)
- [x] Tauri 셸: daemon 프록시 명령 + SSE→이벤트, 토큰은 웹뷰에 안 감. crates/client로 MCP와 daemon 연결 코드 공유
- [x] daemon: 파일 분류(11.4), 과목 목록, 길이(ffprobe), 실시간 문장 이벤트, 다시 시도(요청 JSON 저장), DB 열 자동 추가 마이그레이션, 재시작 후 작업 상태 DB 대체
- [x] ① 라이브러리 표 (검색 /, 과목 필터, Ctrl+N, 드롭하면 추가 창), ② 강의 추가 (분류 표, 역할 수정, 과목 datalist), ③ 처리 중 (단계, 진행 바, 경과/남음, 최근 5줄, 다시 시도)
- [x] 브라우저 미리보기로 실제 daemon 연결 확인 (90초 클립 37초 처리), 라이트/다크, 포커스 링, 체크리스트 G 코드 grep
- [x] Tauri 디버그 앱 실행 확인
- [x] unslop 플러그인 설치(heydamir/unslop, 스킬 전용, 내용 확인) + headless 세션으로 읽기 전용 검수 2회
  - 1차: 체크리스트 No 6개 + 재진입 상태 버그(높음) → 전부 수정. 2차: 이전 지적 20/26 해결, 나머지와 새 지적(Tauri 이벤트 섞임, seq 역전, STT 시간) 수정
  - 결과: bench/unslop-m7.md, bench/unslop-m7-2.md
- [x] Tauri 창에서 드래그 드롭 → 회차 추가 창 (2026-11-29 사용자 확인)
- [ ] 반복 환각 로컬 감지 (처리 중 화면에서도 보임) (지금은 PDF 섹션 머리글), 슬라이드 이미지 width 파라미터, get_related/search/export/materials (M10~M15)

## M7.5 과목 중심 구조 (학습 도구 전환 ①)
- [x] core: subjects 테이블, lectures.subject_id/no, 예전 subject 문자열 마이그레이션, 과목 추가/이름 변경/삭제 (테스트 2개)
- [x] daemon: GET/POST /subjects, PATCH/DELETE /subjects/{id} (중복 이름 409, 이름 변경 시 용어집 파일 이동)
- [x] app: 왼쪽 과목 목록(추가·선택·과목 없음), 과목 화면(회차 표, 이름 바꾸기, 삭제 확인, 회차 추가), 첫 과목 빈 화면
- [x] 브라우저 미리보기로 확인: 마이그레이션, 추가/중복 거절/이름 변경/삭제, Ctrl+N, 처리 화면 왕복, 과목 없음
- [ ] 과목 없는 회차를 과목으로 옮기기, 회차 번호 수정
- [~] ③ 학습 대화 (진행 중, 아래 M9) → ④ 카드+FSRS → ⑤ 퀴즈 → ⑥ 노트·개념도·진도

## M8 노트 리더 (학습 도구 전환 ②)
- [x] core: 발화 시각(Utt), 교정본 요약/메모(Corrected) 구조체로
- [x] daemon: GET /lectures/{id}/reader (슬라이드·교정본·발화·단어 확률), GET /lectures/{id}/media (tower-http ServeFile, Range)
- [x] Tauri: `http://lecnote.localhost/<경로>` 스킴 → 토큰 붙여 daemon 전달, 끝 열린 Range는 4MB로 자름
- [x] app: 3단 리더(슬라이드 목록 220 / 본문 68ch / 영상+요약 320), 교정본·원문·차이 보기, 저신뢰 점선 밑줄+확률 툴팁, 문장 클릭 → 영상 이동, 재생 중 현재 문장 표시 + 슬라이드 자동 넘김, J/K·Space·D·/ 단축키, 노트 검색, 리더에선 과목 목록 접음
- [x] 차이: 단어 LCS, 숫자열이 실제로 바뀐 곳만 경고색 (node --test 3개)
- [x] 브라우저 미리보기 1280x800 확인: 7장 회차, J 이동 시 영상 4:55로, 차이 "변경 12 · 숫자", 재생 따라 4→5장, 원문 저신뢰 16개
- [x] Tauri 창에서 영상 재생·이동·문장 클릭 이동 (2026-11-29 사용자 확인)
- [x] unslop 검수 (bench/unslop-m8.md): AI티 0, 지적 약 25개 → 아래 제외하고 반영
  - 교정본 단어를 원문과 LCS로 맞춰 발화 시각·확률 연결 → 교정본에서도 문장 클릭 이동, 현재 문장, 저신뢰 밑줄. `[?단어]`는 미확정 밑줄 + 개수
  - 문장 = role=button + Enter, Space는 버튼·영상 위에선 기본 동작, 단축키는 e.code(한글 자판에서도 동작), 검색 Enter/Esc/J·K는 결과 안에서
  - 쪽 번호 잘림, 본문 68ch를 16px 기준으로, 일시정지 중 막대 이동도 슬라이드 따라감, color-scheme, 현재 썸네일/포커스 구분, 교정 점 회색
  - 갱신 실패 한 줄 알림, 리더 다시 시도, 음성 회차는 전사문 전체 한 구간, 과목 만들기 버튼/Enter·Esc 안내, 한글 조합 Enter 무시
  - del/ins, 1,000→1000은 숫자 변경 아님, 차이 단축키는 툴팁 kbd, 요약 없으면 칸 숨김, 교정 메모 라벨, 머리글 과목·회차, 날짜 정렬, 빈 상태·문구, max-w-5xl, 사이드바 h-7/p-3, 4px 격자
  - 안 함: 슬라이드 sticky(실사용 후 판단), 열 크기 조절·Lenis(보류), 드래그 중 표시, 차이의 문단 유지·여백 라벨
- [ ] 음성 전용 회차 구간 보기(M13), 관련 탭(M12), 채팅 탭(③), Lenis(안 넣음: 기본 스크롤로 충분)

## M9 과목 홈 + 학습 대화 (학습 도구 전환 ③, 진행 중)
- [x] claude 2.1.330 플래그 확인. 사용자 훅·플러그인이 앱 대화에 섞임(caveman 등 ~22k 토큰) → `--setting-sources local` + 대화별 빈 작업 폴더로 차단. `--bare`는 OAuth를 못 써서 제외
- [x] core: chats(과목/회차 범위, claude_sid, started, 토큰), messages(user/assistant/tool/error) + 과목 삭제 시 대화 삭제 (테스트)
- [x] daemon chat.rs: 대화마다 claude -p stream-json, `--session-id` 첫 실행 / `--resume` 재실행, 동시 2개, 10분 유휴 종료, 중단, CREATE_NO_WINDOW, MCP 범위(LECNOTE_SCOPE), 범위 안내문 파일
- [x] API: /chats(목록·생성), /chats/{id}(조회·이름·삭제), messages, stop, events(SSE)
- [x] API E2E: 도구 호출 → 글자 스트리밍 → 저장, 이어 보내기 4.5s, 중단 후 --resume로 맥락 유지
- [x] Tauri watch_chat 채널 (relay 공용화)
- [x] app: 과목 화면 탭(홈/회차), 홈 = 최근 회차 3 + 학습 대화, 새 대화 창(범위 선택), 대화 화면(목록/대화/범위·사용량, 마크다운 표·코드, 도구 한 줄, 빠른 명령, Ctrl+Enter, 중단, 다시 보내기)
- [x] 브라우저 확인: 과목 전체 대화에서 list_lectures 호출 + 표 답변, 회차 대화 기록 표시
- [x] 구독 해제: Tauri `unwatch(채널 id)`로 Rust 쪽 SSE 읽기 작업 abort (작업·대화 둘 다)
- [x] Tauri 창에서 대화(스트리밍·중단) (2026-11-29 사용자 확인)
- [x] 대화 머리글: 이름 바꾸기(인라인), 삭제(확인 창, 작업 폴더도 삭제)
- [x] GET /claude/status (`claude --version`, 10초 제한). 없으면 대화 화면에 한 줄 안내. 로그인 확인은 토큰이 들어서 첫 메시지 오류로 대신
- [ ] 분기(--fork-session), KaTeX, 앱 종료 시 claude 정리(Job Object)
- [x] unslop 검수 (bench/unslop-m9.md): AI티 0, 지적 약 40 → 반영
  - 높음: 새 대화 범위가 다른 과목 회차로 남는 경로(창 key·닫을 때 초기화 + daemon 소속 검사), 대화 6개 넘으면 모두 보기, 빠른 명령은 덧붙이기, 중단 시 쓰던 답 유지(daemon도 저장) + "중단함" 회색 한 줄
  - 중간: 오늘 판단을 현지 날짜로(UTC 버그, 테스트), 대화 폭 68ch를 16px 기준으로, 도구 줄 ▸ 제거·완료/실패 글자, 발신자 묶음, error/stopped 때 목록 갱신 + 답하는 중이면 3초 갱신, 실행 점 회색, 재진입 시 쓰던 답(daemon draft) 이어 보기, 바닥 근처일 때만 따라 스크롤, 대화별 입력 보존, 동작별 오류 문장·다시 불러오기, 대화 목록 로딩 상태, .md em/blockquote/hr/h4~6, 넓은 표 가로 스크롤, 링크는 글자로만·원격 이미지 안 불러옴, 답 속 [?..] 밑줄, 탭 화살표 키·aria-controls·tabpanel, 과목별 탭 기억
  - 낮음: 비활성 행 표시, 대화 만들기 중복 방지·처리 안 된 회차 안내, 홈 대화에 01회차 표시, 목록 h-7/p-3/bg-surface·선택/hover 구분, 아이콘 툴팁, 빈 입력 보내기 비활성·Esc 중단·보낸 뒤 포커스, 중단 실패 처리, 입력 틀 포커스 링 정리, 커서는 마지막 블록 끝, "답을 준비하는 중", Claude Code 다시 확인, 사용량 라벨, 과목 범위 빠른 명령 문구, 답의 용어(회차, 내부 id 금지), 이름 바꾸기 Esc 취소, 실패한 메시지는 기록 안 함, 다이얼로그 열려 있으면 Ctrl+N 무시, 4px 격자
  - 안 함(보류): KaTeX(의존성 3개, 수식 쓰는 과목 생기면), 도구 줄 펼치기(결과 요약을 daemon이 보내야 함), 근거 (#3, 03:41) 링크, 분기, 맥락 패널의 슬라이드·교정 수, 탭 단축키
- [ ] 사용량: 첫 턴 입력 ~88k(대부분 캐시 읽기). 범위 안내문·도구 수 줄이면 감소 여지

## M10 암기 카드 + 간격 복습 (학습 도구 전환 ④)
- [x] core fsrs.rs: FSRS-5 기본 가중치, 목표 기억률 90%, "다시"는 10분 뒤, 같은 날 다시 보면 단기 공식 (테스트 4)
- [x] core: cards(qa/cloze, 과목·회차·슬라이드, 같은 과목 같은 앞면 금지), reviews 기록, 과목 목록에 카드 수·오늘 복습 수(현지 자정 기준) (테스트)
- [x] daemon cards.rs: /cards 목록(due=1이면 버튼별 다음 간격), 추가(앱·MCP, 50장까지, 검사·회차 소속 확인), 고치기, 삭제, /cards/{id}/review
- [x] MCP add_cards: 과목은 세션 범위에서, 회차 범위면 회차 자동, 범위 밖 회차 거절. 대화 안내문에 카드 규칙
- [x] app: 홈 맨 위 "오늘 복습할 카드 N장 + 복습 시작", 카드 탭(추가 폼 qa/빈칸, 목록, 고치기, 삭제), 복습 화면(Space 답 보기, 1~4 평가, 버튼에 다음 간격, Esc), 대화 빠른 명령 "카드 만들기", 과목 삭제 창에 카드 수
- [x] 브라우저 확인(1280, 다크·라이트): 직접 추가 2장, 복습 다시→알맞음 흐름, cloze 빈칸/공개, 마침 화면
- [x] Claude E2E: 회차 범위 대화 "카드 4장" → get_outline/get_slides/add_cards, 근거 슬라이드 붙어 저장 (23초)
- [x] 앱 아이콘 교체 (사용자 제공 파형+노트 줄)
- [ ] 이미지 가림 카드(D.8), Anki 내보내기, 시험 날짜로 간격 압축, 가중치 최적화(reviews 쌓인 뒤)
- [x] 카드 글의 `코드`는 코드 조각, ** 는 지움 (마크다운 전체는 안 씀)
- [x] unslop 검수 (bench/unslop-m10.md): AI티 0, 지적 27 → 반영
  - 높음: 마지막 카드 "다시"가 곧바로 다시 나옴 → 대기 상태("N분 뒤에 나옵니다" + 지금 보기 + 타이머), 틀린 수는 하루 이상 지나 잊은 경우만. 카드 삭제 확인 창
  - 중간: 초록 버튼 keycap·간격 글자 대비, 줄바꿈 빈칸 노출([sS]), 빈칸 답은 밑줄(초록 안 씀), 추가·저장·삭제 진행 중 상태와 준비 검사, 목록 오류 분리 + 다시 불러오기, 표 한 줄 고정 + 답 둘째 줄, 빈칸은 카드마다 하나(서버 검사, 안내문), 홈 복습 줄은 카드 있을 때만·이중 선 제거, 버튼 포커스 중 Space는 버튼에, 답 보면 알맞음 포커스, 숫자패드
  - 낮음: 글자 크기 text-lg/text-read, 2px 간격 제거, 빈칸 sr-only, 종류 토글 aria-pressed, 추가 뒤 앞면 포커스, 아이콘 툴팁, 서버 문장 화면 용어·마침표, 마친 카드 수, 빈 복습 문구, 창 포커스 때 갱신, "전체 카드 N장", 복습 시작 버튼 모양 통일, 답 40자 넘으면 안내
  - 안 함(보류): 카드에서 근거 슬라이드로 이동
- [x] 평가 되돌리기: reviews.prev(평가 전 due·S·D·last_review·lapse JSON), POST /cards/{id}/undo, 복습 화면 "되돌리기 Z" (마지막 1번, 테스트·브라우저 확인)

## M11 퀴즈 (학습 도구 전환 ⑤)
- [x] core: quizzes / questions(mcq 선지 JSON, 정답 번호 1부터 | short 모범 답안, Bloom 수준, 해설, 근거 슬라이드) / attempts, 한 트랜잭션 저장, 마지막 풀이 기준 틀린 문항 (테스트)
- [x] daemon quiz.rs: /quizzes 목록·저장, /quizzes/wrong, /quizzes/{id} 문항·삭제, /questions/{id}/attempt. 문항 검사(선지 2~5개·중복·"모두 맞다" 금지·해설 필수·정답 번호 범위) (테스트). cards와 과목·회차 확인 함수 공유
- [x] MCP save_quiz (과목은 세션 범위, add_cards와 target_subject 공유), 대화 안내문에 퀴즈 규칙(연구 C.2·G.3 요약), 빠른 명령 "예상 문제" → "퀴즈 만들기"
- [x] app: 퀴즈 탭(목록, 마지막 결과, 삭제 확인, 틀린 문항 N개 다시 풀기), 풀이 화면(한 문항씩, 1~4 고르기·Enter 확인·Enter 다음, 정답 ✓/고른 오답 ✕, 해설 마크다운, 단답은 모범 답안 보고 스스로 채점, 결과 + 틀린 문항 다시 풀기)
- [x] 코드 글꼴 합자 끔 (!= 가 ≠ 로 보이던 것)
- [x] Claude E2E: 회차 대화 "퀴즈 5문항" → get_outline/get_slides/save_quiz 45초. 브라우저에서 5문항 풀기, 틀린 문항 다시 풀기
- [x] 대화 답에 정답 위치를 적어 버림 → 안내문에 "정답·해설은 채팅에 쓰지 않는다"
- [x] 단답 문항 화면 확인 (API로 넣은 확인용 퀴즈)
- [x] Tauri 창 확인: 퀴즈 풀기 (2026-11-29 사용자 확인)
- [ ] 오답을 다음 퀴즈 생성에 넘기기(weak_items), 정답률로 난이도 다시 매기기(C.3), 기출 스타일
- [x] unslop 검수 (bench/unslop-m11.md): AI티 0, 지적 약 22 → 반영
  - 높음: 풀이 저장 실패 시 갇힘 → 판정은 즉시, 저장 실패면 "다시 저장", 저장돼야 다음
  - 중간: 마우스로 고른 뒤 Enter 확인, 다음 버튼 포커스(ref), 문항마다 key, 단답 1/2 채점·포커스, 선지 button→role=radio div(블록 마크다운 허용)+↑↓·Space, 선택 시 코드 배경 유지, "맞힌 문항" = 최근 맞음/푼 문항(+일부), 틀린 문항은 12시간 넘어 다시 맞혀야 빠짐, 결과 목록 제목(코드 밖 첫 줄)·펼쳐서 해설 다시 보기, 채점 바꾸기(Claude 정답 오류·자기 채점 실수, 마지막 기록 교체), 목록/삭제 오류 분리, 틀린 수 실패해도 목록 유지
  - 낮음: 선지 글자 text-read, mt-1, 단답 "모르겠음", 힌트에 동사, "풀지 않음", 행 Tab 정지 중복 제거, 긴 제목 title, 삭제 창 닫힐 때 제목 유지, 선지 radio 이름(aria-labelledby)
  - 안 함(보류): 근거 슬라이드로 이동(M10과 같이 리더 연결 때)

## M12 진도·약한 개념 (학습 도구 전환 ⑥-a)
- [x] core: cards·questions에 concept 열(공백 정리, 30자), Store::progress (카드 수·오늘 복습·7일 복습 수·퀴즈 최근 맞힘·회차별·개념별) (테스트)
- [x] daemon GET /progress, 카드·문항 저장에 concept
- [x] MCP add_cards·save_quiz에 concept 인자, 대화 안내문에 "같은 개념은 늘 같은 이름"
- [x] app: 진도 탭(합계 3칸, 7일 막대, 개념별 결과 약한 순, 회차별 표), 홈 맨 아래 약한 개념 5개(틀린 비율 > 0만, 없으면 안 그림)
- [x] Claude E2E: 퀴즈 4문항에 concept 4개 붙음, 채팅에 정답 안 씀(안내문 수정 효과 확인)
- [x] unslop 검수 (bench/unslop-m12.md): AI티 0, 높음 2·중간 8 → 반영
  - 높음: 지표를 정직하게(문항 = 틀린 문항 목록과 같은 12시간 규칙, 카드 = 하루 이상 지난 복습의 마지막 평가, 정답률 = 처음 풀 때), 행동 연결(개념별 "틀린 문항 풀기" = 개념으로 좁힌 틀린 문항, 오늘 복습 "복습 시작", MCP list_concepts로 기존 이름 재사용·약한 개념 재출제)
  - 중간: 정렬 (틀림+1)/(전체+2) + 이름순(Rust 한 곳에서만), 지난 7일 막대 → 앞으로 7일 복습 예정 숫자 칸, "오늘 복습" 한 뜻, 퀴즈 문구에 전체·푼 문항, 빈 과목 한 줄, 회차 표 일부 표시·"슬라이드 없음"·"문항 없음"
  - 낮음: 숫자 mono, 표 aria-labelledby, 막대 % aria-label, 홈은 틀린 것이 남은 개념만
  - 안 함(보류): 회차 행에서 리더 열기, 직접 만든 카드에 개념 입력, 개념 이름 대소문자 병합, 홈·탭 진도 요청 공유
- [x] Tauri 창 확인: 진도·틀린 문항 풀기 (2026-11-29 사용자 확인)
- [ ] list_concepts를 Claude가 실제로 쓰는지 E2E
- [ ] ⑥-b 요약 노트 + 개념도 (Mermaid, 사용자 승인됨)

## M13 요약 노트·개념도 (학습 도구 전환 ⑥-b)
- [x] mermaid 12.4.0 설치 (사용자 승인), 개념도 열 때만 동적 로드 → 별도 청크(mermaid.core·parser)
- [x] core: notes(summary|map, 과목·회차, 마크다운 본문) (테스트)
- [x] daemon notes.rs: /notes 목록·저장, /notes/{id} 조회·삭제. 검사(개념도는 mermaid 블록 필수, %%{init} 지시문 거절) (테스트)
- [x] MCP save_note (요약 = 개념 단위·근거 범위·확인 질문·헷갈리는 점 표, 개념도 = 노드 15개 이하·간선 라벨·accTitle), 안내문, 빠른 명령 "요약 노트"·"개념도"
- [x] app: 노트 탭(목록·삭제 확인), 노트 화면(마크다운, 개념도는 관계 라벨 가린 채 열고 "관계 보기"로 공개), Md의 ```mermaid → 도식(securityLevel strict, 다크/라이트 따라 다시 그림, 실패 시 원문 + 안내)
- [x] 넓은 개념도: 칸에 맞춰 줄이되 75%까지만, 넘치면 가로 스크롤 (처음엔 칸에 맞춰 글자가 못 읽을 만큼 작았음)
- [x] Claude E2E: 회차 대화 "요약 노트와 개념도" → save_note 2번 45초, 브라우저에서 둘 다 렌더
- [x] **굵게** 뒤에 한글이 바로 붙으면 기호가 그대로 보이던 것 → remark-cjk-friendly 2.3.4 (사용자 승인), 노트·채팅 공용 Md에 적용. 요약 노트에서 남은 ** 0개 확인
- [x] unslop 검수 (bench/unslop-m13.md): 높음 2·중간 9 → 반영
  - 높음: Mermaid click 링크가 strict에서도 살아 앱 창을 외부로 보낼 수 있던 것 → 렌더러에서 click·style·classDef·linkStyle·class·머리말·%%{} 제거(채팅·퀴즈 도식도), SVG의 <a> 벗기고 클릭 막음, 서버도 같은 줄 거절. 관계 가리기 → 라벨 자리에 "?" 표시, 눌러서 하나씩 공개 + "관계 모두 보기"
  - 중간: 개념도 판단을 kind로, 그릴 때마다 새 id(테마 바꿀 때 높이 무너짐), 쓰는 중인 채팅 답은 도식 대신 원문, 오류 문장 한국어, 요약 68ch·개념도 5xl, 노드 7개 넘으면 TD, 근거 줄은 슬라이드 번호만, 과목 전체 노트 근거에 회차, 노드 20개 넘으면 경고, accTitle 없으면 aria-label, 본문 포커스
  - 낮음: 창 크기 따라 CSS로 맞춤(min 75%·max 원래), import 실패 다시 시도, 그리는 중 높이 확보, 테마 바뀔 때만 initialize, 지운 노트는 다시 불러오기 숨김, Esc 조합·IME 무시, 표 이름, 날짜 함수 공용(mmdd)
  - 안 함(보류): Tauri CSP·창 이동 차단(Tauri 창에서 확인 필요), 확인 질문을 카드로 보내기, 근거 → 리더 링크(P4), 자동 점검 전체(K)
- [x] Tauri 창 확인: 노트·개념도(? 공개, 테마 전환) (2026-11-29 사용자 확인)
- [ ] Tauri CSP·창 이동 차단

## M14 사용자 피드백 (2026-11-29, Tauri 창 확인 뒤)
- [x] 과목별 하루 학습량: subjects.new_per_day·reviews_per_day(비우면 제한 없음), 오늘 이미 본 카드는 한도와 상관없이 끝까지, 과목 목록·진도·복습 화면이 같은 한도 적용 수 (테스트). 카드 탭 맨 위 "하루 학습량" 칸 (Enter·칸 벗어나면 저장)
- [x] 회차 글 정리본: slide_digests(회차·슬라이드별, 다시 만들면 덮어씀), MCP save_digest, 리더 "정리" 보기(기본), "정리본 만들기" 버튼 = 회차 범위 대화를 만들어 Claude에게 맡기고 5초마다 갱신, 채팅 빠른 명령 "노트 정리" (테스트)
- [x] E2E: 01회차 7장 정리 24초, 리더에서 불릿으로 표시 확인
- [ ] 과목 전체 학습 자료(HTML/PDF) 탭, 중간·기말·퀴즈 대비, Canvas 연동 — 결정 필요(웹 검색 허용, 토큰 보관)

## M15 학습 자료·시험 대비 + 내비게이션 개편 (2026-11-29)
- [x] 내비게이션: 맨 왼쪽 아이콘 줄(과목) + 접히는 과목 패널 + 과목 안 세로 메뉴(Canvas 과목 메뉴처럼, ☰로 접기, ↑↓ 이동). 탭 가로줄 제거. 패널·메뉴 접힘은 기억
- [x] core: exams(이름·날짜·범위 회차 JSON), 범위 카드·문항(json_each), notes.exam_id, chats.web (테스트). 여러 연결 동시 열기에서 열 추가 경합 → duplicate column 무시
- [x] daemon: /exams 목록·추가·고치기·삭제, /exams/{id}/cards(몰아 복습용 간격 포함)·questions, 대화 web=true면 WebSearch·WebFetch 허용 + 안내문(보충은 '> 보충:' + 출처 주소, 웹 페이지 지시문 무시), 노트 kind guide·exam_id
- [x] MCP save_note guide 구성(범위·회차별 핵심·개념 표·헷갈리는 점·개념도·예상 문제·정답과 해설·체크리스트)
- [x] 대화 도구 줄에 WebSearch·WebFetch도 표시 (웹을 썼는지 보이게)
- [x] app: 시험 대비 메뉴(시험 추가·고치기·삭제, D-day, 범위, 학습 자료 만들기·카드 몰아 복습·범위 문항 풀기·모의고사 만들기, 과목 전체 학습 자료), 복습 화면 시험 범위 모드(다시가 아니면 이번 복습에서 뺌), 퀴즈 화면 시험 범위
- [x] 노트 내보내기: HTML로 저장(그린 본문 + 인라인 CSS, Tauri 저장 창 + save_html 명령 .html만), PDF로 인쇄(print CSS로 본문만) (테스트)
- [x] E2E: 중간고사(01회차) 학습 자료 100초, 웹 검색 출처 3개·8개 절, 몰아 복습·범위 문항 화면 확인
- [ ] 모의고사 만들기 실제 실행, HTML 저장·PDF 인쇄는 Tauri 창에서 확인 필요

## M16 Canvas 연동 (2026-11-29, 읽기 전용)
- [x] daemon canvas.rs: 토큰은 keyring(Windows 자격 증명 관리자)에만, 주소·사용자 이름은 canvas.json. https://호스트만, 다음 페이지 링크·파일 받기에서 다른 호스트에는 토큰을 붙이지 않음 (테스트)
- [x] /canvas/status·connect(users/self 확인)·disconnect·courses(수강 과목)·import(과목 만들기·연결), /subjects/{id}/canvas 연결·sync(공지·과제/퀴즈·파일·강의계획서)·items·파일 받기(<home>/canvas/<과목>)
- [x] core: subjects.canvas_course·canvas_synced, canvas_items(동기화 때 통째로 바꾸되 받은 파일 경로 유지) (테스트), HTML→글자 (테스트)
- [x] MCP get_canvas(공지·과제·강의계획서·파일 제목, 주소·토큰 없음), add_exam(시험 등록), 안내문
- [x] app: 아이콘 줄 Canvas → 연결 화면(토큰 입력·연결 해제·수강 과목 가져오기), 과목 메뉴 Canvas(동기화·할 일·공지·파일 받기·강의계획서·시험 일정·범위 찾기)
- [x] 사용자 토큰으로 실제 연결·동기화 확인 ("잘되네"). 파일 목록은 이 과목에서 학생 권한 401(종류별 실패로 표시)

## M17 화면 개편 + 대시보드·캘린더 (2026-11-29)
- [x] 과목 패널 접기 버튼, 과목 메뉴 묶음(공부·연습·기록·연결), 학습 대화를 따로 메뉴로, 과목 홈 = 오늘 할 일(복습·다음 시험·다음 마감)·최근 회차·약한 개념
- [x] Canvas 일정(calendar_events type=event, all_events) 동기화 kind 'event', core calendar()(시험 날짜·과제 마감·일정, 시각 순) + GET /calendar (테스트)
- [x] 아이콘 줄: 대시보드·과목·캘린더·Canvas (마지막 화면 기억, 처음은 대시보드)
- [x] 대시보드: 과목 카드(회차·카드·오늘 복습·다음 시험 D-day·다음 마감) + 할 일(전 과목 복습, 2주 안 시험·마감·일정)
- [x] 캘린더: 월 보기(일요일부터 6주), 과목 색 점, 하루 3개 + n개, 누르면 그 과목 시험 대비/Canvas 메뉴 (calendar.ts 테스트)
- [x] 브라우저 확인: 실제 데이터(미분방정식 과제 5개·중간고사) 대시보드·캘린더·이동·패널 접기·학습 대화 메뉴
- [x] 대시보드 최근 공지 8개(전 과목, 시험·범위·휴강 공지 굵게, 누르면 과목 Canvas 메뉴), GET /canvas/announcements (테스트)
- [x] Canvas 401 구분: WWW-Authenticate·"token"이면 토큰 문제, 그 밖은 권한 없음 (실제 파일 목록 401 확인, 테스트)
- [x] 앱 시작 때 daemon이 둘 뜨던 문제: 동시 호출이 각자 띄움 → client ensure()를 Mutex로 한 번에 하나 (배포판에서 daemon 1개 확인)
- [ ] 다음(선택): MCP·앱이 같은 순간 띄울 때 대비 daemon 쪽 단일 실행 잠금

## M18 시험 대비 복습 간격 + 과목 삭제 (2026-11-29)
- [x] core: 범위 카드의 다음 복습이 가장 가까운 시험 전날 0시(현지)를 넘지 않게(review_card·버튼 미리보기), 전날 이후는 당기지 않음, "다시"(10분)는 그대로 (테스트)
- [x] 시험을 만들거나 고치면 범위 카드의 먼 복습을 전날로 당김, daemon 시작 때 남은 시험 전부 한 번 맞춤 (테스트)
- [x] 과목 목록 줄에 마우스를 올리면 삭제 버튼, 확인 창 공용(DeleteSubjectDialog), 문구 바로잡음: 노트·퀴즈·시험·Canvas 항목도 함께 지워짐(예전 문구는 노트가 남는다고 잘못 안내)
- [x] 브라우저 확인: 임시 과목 만들어 목록에서 삭제

## M19 화면 개편 적용 (시안 docs/prototype/layout.html → 앱, 2026-11-29)
- [x] lib/layout.ts: 창 폭 → 사이드바/오른쪽 패널/옆 창 열 배치 (옆 창 위아래 → 오른쪽 겹침 → 사이드바 겹침 → 옆 창 겹침) (테스트)
- [x] 위쪽 줄: 사이드바 토글(Ctrl+B), 뒤로/앞으로(Alt+←/→), 현재 위치, 오른쪽 패널 토글(Ctrl+.)
- [x] 통합 사이드바: 대시보드·캘린더, 과목 묶음(접기, 과목 메뉴), 최근 대화, Canvas 연결. 아이콘 줄·과목 세로 메뉴 제거
- [x] 오른쪽 패널: 화면별 정보(일정·공지 / 학습 대화 / 이 회차 대화·노트) + 진행 중인 작업(처리 중 회차, 답하는 중 대화 멈추기)
- [x] 옆 창: 대화·노트를 본문 옆에 열기, 위아래로 나누기, 넘치면 위아래로 쌓고(3칸) 탭
- [x] 대시보드: 오늘(복습) + 과목 표, 일정·공지는 오른쪽 패널로
- [x] 브라우저 확인(1500/1150/780 폭, 옆 창 위아래, 뒤로/앞으로, 리더)
- [x] 리더·노트·복습·퀴즈·처리 화면 안의 "← 과목" 줄 제거(위쪽 줄이 대신, Esc는 그대로), 옆 창 대화는 빠른 요청 버튼 빼고 입력칸 2줄
- [x] 처리 작업 취소: 대기 중은 꺼낼 때 건너뜀, 실행 중은 whisper abort 콜백·단계 사이에서 멈춤, 다시 처리하다 취소하면 이전 결과(ready) 유지. POST /jobs/{id}/cancel(끝난 작업 409), 처리 중 화면·오른쪽 패널 취소 버튼 (실제 daemon으로 확인)
- [x] 끝난 작업 목록: GET /jobs/recent(완료·실패·취소), 오른쪽 패널 "끝남 N개 · 실패 M개" 펼치기 (테스트)

## M20 설치 파일 (2026-11-29)
- [x] NSIS 설치 파일(현재 사용자, 한국어): 앱 + daemon·MCP 서버(externalBin, 앱 옆) + pdfium.dll. scripts/build-installer.ps1 → E:\ct\lecnote\release\bundle\nsis\lecnote_0.1.0_x64-setup.exe (16.6MB)
- [x] 음성 인식 모델(3.1GB)은 설치 파일에 못 넣음 → 앱 첫 실행 때 본문 위 "모델 받기"(Hugging Face, 끊기면 이어 받기, 크기 검증). daemon /models/status·/models/download (임시 폴더에서 받기·이어 받기 확인)
- [x] pdfium 찾기: LECNOTE_PDFIUM_DIR → 데이터 폴더/pdfium → daemon 옆
- [x] 이 컴퓨터: %APPDATA%\lecnote\models → E:\...\lecnote\models 정션(모델 다시 받지 않음). 설치본은 새 데이터로 시작
- [x] 설치 시험: 파일 5개(앱·daemon·MCP·pdfium·uninstall), daemon 1개, 모델 인식, pdfium 로드(24쪽), Claude Code 인식 확인. 단 Claude 앱 샌드박스 안이라 가상화된 위치에 설치돼 지움
- [x] 사용자가 Claude 밖에서 설치: 설치 폴더에서 실행·daemon 1개·pdfium·Claude Code·Canvas(자격 증명 관리자) 확인. 모델은 정션 대신 앱의 모델 받기로 C:에 받기로 함 ffmpeg·Claude Code는 따로 설치돼 있어야 함. 빌드에 target-cpu=native라 다른 PC에선 안 돌 수 있음

## M21 CMD 창·작업 대기열 (2026-11-29)
- [x] 처리 중 CMD 창: 콘솔 없는 daemon(DETACHED)이 ffmpeg·ffprobe를 띄우면 창마다 새 콘솔 → CREATE_NO_WINDOW (media 2곳, stt, daemon ffprobe. claude는 이미 적용) (실행 중 ffmpeg 창 없음 확인)
- [x] 작업 대기열: DB 대기열(jobs.prio), 작업 스레드는 next_queued→claim_job(취소와 겹치면 한쪽만), 앱을 다시 켜도 대기 중은 이어서·실행 중이던 것은 중단 표시. GET /jobs/queue(단계·진행률), POST /jobs/{id}/move(-1·1·맨 앞) (테스트, 실제 daemon에서 순서 바꾸기 확인)
- [x] 오른쪽 패널: 대기열 순서대로 실행 중(단계·%)·대기 n, 맨 앞/위/아래, 취소. 회차 추가에 영상 여러 개 → 파일 이름 순으로 회차마다 대기열
- [x] 버그: whisper-rs 0.16 set_abort_callback_safe가 이중 Box를 구체 타입으로 읽어(UB) 인식 시작 즉시 daemon이 죽거나 멈춤 → 직접 트램펄린. 148f71f 설치 파일에 이 버그가 들어 있었음 → 다시 빌드
- [x] 회차 추가 "빠른 처리" 켜기/끄기(기억): greedy(beam 1). 10분 실측 1시간 20.6분 → 12.2분, CER 8.33% → 11.16%, 용어 90% → 80%
- [x] 속도 연구 실험 파일 정리(q5_0·Silero 모델, bench 결과 12개, 로그). 결과는 context-notes 표

## M22 Canvas 파일 넓히기 (2026-11-29)
- [x] 파일 목록 = 파일 메뉴 + 주차(모듈)의 Canvas 파일 + 과제 설명 속 첨부 링크(/files/ID). 파일 메뉴가 막혀도(학생 401) 첨부는 하나씩 가져옴. 출처(주차 이름·"과제 첨부: …")를 함께 저장·표시 (테스트, 실제: 미분방정식 4개·객체지향 14개)
- [x] 파일 글자 읽기 GET /subjects/{id}/canvas/files/{file}/text: PDF(쪽마다), hwpx·docx·pptx·xlsx(Windows tar로 풀어 XML 글자), 텍스트·코드. hwp는 못 읽는다고 안내. MCP read_canvas_file, get_canvas 파일 목록에 [파일 id]·출처 (테스트, 실제 대화에서 3차 과제 pdf·hwpx 읽음)
- [x] 확인: 주차학습(강의노트 PDF·강의 영상)은 Canvas 모듈의 ExternalTool(학교 학습 도구 LearningX)이라 Canvas 토큰으로 못 가져옴 (미분방정식 16주 5개, 객체지향 13개 모두 ExternalTool)
- [x] 주차학습 강의노트 가져오기: Canvas 토큰 → 외부 도구 세션 없는 실행(과목 메뉴 단위, 항목 보기로 실행하면 열람·출석 기록에 닿을 수 있어 피함) → LTI 폼 제출 → LearningX xn_api_token → /learningx/api/v1/courses/:id/modules?include_detail=true → commons 문서(content.php의 원본 받기 주소). 파일 목록에 "주차학습 N주차"로, id는 -(항목 id) (테스트, 실제: 미분방정식 3개·객체지향 12개, 25.5MB PDF 받기·38쪽)
- [x] 스캔·필기 PDF 이미지로 읽기: 쪽당 글자 30자 미만이면 scanned로 표시, MCP view_pages(file_id 또는 material_id, 한 번에 4쪽) → pdfium 컬러 렌더 1100px → ffmpeg JPEG(쪽당 약 140KB, 0.9s). API /subjects/{id}/canvas/files/{file}/page/{n}, /materials/{id}/page/{n} (테스트, 실제 대화: 1장 노트 3쪽 예제 1 정답)
- [x] 과목 자료(직접 추가): 과목 메뉴 "자료"에서 파일 고르기·끌어다 놓기 → 데이터 폴더 materials/<과목>에 사본(같은 이름은 "(2)"), 목록·삭제(사본만). Claude는 get_materials → read_material(PDF·hwpx·docx·pptx·xlsx·텍스트). 과목을 지우면 사본 폴더도 (테스트, 실제 daemon에서 24쪽 PDF 읽기·삭제 확인, 화면 확인)
- [x] 설치 파일이 설치·제거 전에 lecnote-daemon·lecnote-mcp를 끈다(NSIS 훅). 앱 창을 닫아도 daemon이 살아 있어 "파일을 열 수 없습니다"가 났음
