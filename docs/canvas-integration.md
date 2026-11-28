# Canvas LMS(학교 e-campus) 연동 아이디어

상태: 조사·고안만 함 (2026-11-28, 하위 에이전트 조사). 구현 전. 미확인 항목은 4장.
API 문서: https://developerdocs.instructure.com/services/canvas/resources/ (아래 표의 `xxx.md`는 이 경로 뒤 파일명)

원칙: 모든 호출은 GET(학생 읽기 권한). Canvas 호출은 daemon만 하고, 토큰과 Canvas URL은 MCP 응답에 절대 넣지 않는다.
동기화, 변경 감지, HTML→텍스트, 분류, 검색은 로컬(토큰 0). Claude는 범위 해석, 문제 생성, 용어 선정만 한다.
연결하지 않아도 모든 기능이 동작해야 한다 (PROMPT 11.9).

## 1. 기능 후보

| # | 기능 | 가치 | Canvas API | lecnote 구현 | 난이도 |
|---|---|---|---|---|---|
| 1 | 과목 자동 생성 | 수강 과목이 lecnote 과목·용어집으로 생김 | `GET /api/v1/courses?enrollment_state=active&include[]=term` (courses.md) | 로컬: course→subject 매핑, 학기로 묶기 | 하 |
| 2 | 강의자료 → 첨부 동기화 | 슬라이드·교재 PDF 수동 업로드 불필요, 주차는 모듈 이름으로 | `GET /courses/:id/modules?include[]=items`, `GET /courses/:id/files?sort=updated_at`, `GET /files/:id` (modules.md, files.md) | 로컬: updated_at 비교 → 다운로드 → blake3 중복 제거 → 11.4 자동 분류 | 중 |
| 3 | 다가오는 평가 맞춤 자료 | "다음 주 퀴즈 범위로 문제 만들어줘" | `GET /courses/:id/assignments?bucket=upcoming&order_by=due_at`, `GET /courses/:id/quizzes` (assignments.md, quizzes.md) | 로컬: 설명 HTML→텍스트. MCP `list_assessments` 추가. Claude: 범위 해석, 근거 검색, `save_material` | 중 |
| 4 | 강의계획서로 용어집 시드 | 첫 강의부터 용어집이 있음 | `GET /courses/:id?include[]=syllabus_body`, `GET /courses/:id/front_page` (courses.md, pages.md) | 로컬: HTML→텍스트. Claude: 용어 후보 → `add_glossary_terms`. **whisper initial_prompt로는 쓰지 않는다 (M2 실측 CER 악화)**. 로컬 치환(13.2)과 교정 참고용 | 하 |
| 5 | 녹화 파일 감지 → 자동 import | Files에 올라온 mp4/mp3 자동 처리 | files.md `content_types[]=video/audio`, Kaltura는 `GET /courses/:id/media_objects`, 자막 `GET /media_objects/:id/media_tracks` (media_objects.md) | 로컬: 다운로드 → `import_lecture`. 자막 트랙이 있으면 whisper 대조용 | 중~상 |
| 6 | 공지 반영 | 시험 범위 변경 공지를 놓치지 않음 | `GET /api/v1/announcements?context_codes[]=course_N&start_date=` (announcements.md) | 로컬: 목록, 키워드(시험·범위·휴강) 강조. Claude: 요청 시에만 | 하 |
| 7 | 할 일·마감 목록 | 복습 우선순위 | `GET /planner/items`, `/users/self/todo`, `/users/self/missing_submissions`, `GET /calendar_events` | 로컬 전용 표 | 하 |
| 8 | 교수자 Pages 수집 | 페이지로 올린 강의 노트 검색 | `GET /courses/:id/pages?include[]=body&sort=updated_at` (pages.md) | 로컬: HTML→텍스트, tantivy 인덱스, "기타" 첨부 | 하 |

## 2. 추천 MVP와 위치

- MVP-1: 기능 1 + 2. 11장 첨부 파이프라인 재사용, Claude 비용 0.
- MVP-2: 기능 3. MCP 도구 1개 추가.
- 마일스톤: M11(첨부 처리) 뒤 **M11.5 Canvas 동기화(읽기 전용)**.
  완료 기준: 토큰 등록 → 과목 목록 → 1과목 파일 동기화 → 재동기화 시 새 다운로드 0개 → 토큰이 로그·DB·MCP 응답에 없음.
- 설정 ⑥에 "Canvas 연결" 항목.

## 3. 인증과 위험

- 수동 액세스 토큰(프로필 → Approved Integrations)이 현실적인 1순위. 문서상 "password equivalent", 본인 앱 개인 사용 전제.
  다른 사용자에게 수동 토큰을 받는 배포는 API Policy 위반 → 배포하려면 OAuth 필요.
- OAuth2 개발자 키는 기관 관리자가 발급 → 학생 혼자 불가. 토큰 1시간 만료, refresh token.
- 토큰 차단 시 대체: 기존 드롭존 수동 가져오기, 다운로드 폴더 감시.
- 토큰 보관: Windows Credential Manager (`keyring` 크레이트 등). SQLite·로그 금지. `Authorization: Bearer` 헤더만, URL 쿼리 금지.
  연결 해제 = `DELETE /api/v1/users/self/tokens/:id` + 로컬 삭제. 발급 시 만료일 짧게 안내.
- 스로틀링: 429, `X-Request-Cost`/`X-Rate-Limit-Remaining`. 동시성 1, 429 시 지수 백오프, 앱 시작 시 1회 동기화.
- 페이지네이션: `per_page` + `Link` 헤더 `rel="next"`를 그대로 따라감.
- 강의 영상: Kaltura는 media object로 보이나 학생 다운로드 가능 여부 미확인. Panopto 등 LTI 영상은 링크만 → 사용자가 받은 파일을 가져온다.

## 3.5 강의 영상 받기: learningx-downloader 검토 (2026-11-28)

- github.com/mechaminu/learningx-downloader: 경희대 eCampus용 Chrome 확장(MV3) + 별도 로컬 Node 백엔드(localhost:52022).
  Canvas API가 아니라 브라우저 로그인 세션으로 commons.khu.ac.kr 플레이어의 비공개 엔드포인트(content.php XML, token 붙은 media URL)를 쓴다.
  라이선스 미확인(LICENSE 404), 스타 1개 포크.
- 결정: lecnote에 통합하지 않는다. 비공개 엔드포인트는 깨지기 쉽고, 학교 약관·저작권 판단은 사용자 몫이며, 라이선스가 불명확하다.
- 대신: 사용자가 직접 고른 도구로 받은 파일을 lecnote가 **폴더 감시로 자동 import**. lecnote는 로그인 정보·비공개 주소를 전혀 다루지 않는다.

## 4. 미확인

- 학교 e-campus가 학생 수동 토큰 발급을 허용하는지 (프로필 화면에서 직접 확인 필요)
- 토큰 scope를 읽기 전용으로 좁힐 수 있는지
- Files 탭이 숨겨진 과목의 `/courses/:id/files` 403 여부, 모듈 아이템 경유 우회 가능 여부
- `content_types[]`, `sort`가 과목 단위 files 엔드포인트에서도 되는지 (문서엔 folders만)
- `per_page` 최대값 (관행상 100)
- 퀴즈 문항 내용 학생 조회 가능 여부 (아마 불가 → 기출은 첨부 파일 의존)
- Kaltura `media_sources` 다운로드, `media_tracks` 자막 유무
- 강의계획서가 `syllabus_body` 대신 PDF로만 있을 가능성 → 기능 2로 받은 뒤 기능 4
