// lecnote daemon: 127.0.0.1 로컬 HTTP API(랜덤 토큰 인증), 작업 큐(GPU 작업 1개씩), SSE 진행률

mod api;
mod canvas;
mod cards;
mod chat;
mod exams;
mod learningx;
mod materials;
mod models;
mod notes;
mod pipeline;
mod quiz;

use axum::{
    Json, Router,
    extract::{Path, Request, State},
    http::StatusCode,
    middleware::{self, Next},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::{get, patch, post},
};
use lecnote_core::{DbError, Store, file_hash, home};
use pipeline::{Bus, CANCELLED, Ev, JobSpec, Worker};
use serde_json::{Value, json};
use std::convert::Infallible;
use std::sync::{Arc, Mutex, mpsc};
use tokio_stream::{Stream, StreamExt, wrappers::BroadcastStream};

#[derive(Clone)]
struct App {
    token: Arc<String>,
    store: Arc<Mutex<Store>>,
    /// 작업 스레드 깨우기 (대기열 자체는 DB jobs: status queued, prio 순)
    queue: mpsc::Sender<()>,
    bus: Bus,
    chats: chat::Chats,
}

#[tokio::main]
async fn main() {
    let home = home();
    std::fs::create_dir_all(&home).expect("데이터 폴더 생성 실패");
    let db = home.join("library.db");

    let mut raw = [0u8; 32];
    getrandom::fill(&mut raw).expect("OS 난수 실패");
    let token: String = raw.iter().map(|b| format!("{b:02x}")).collect();

    let bus = Bus::new();

    // 작업 스레드: DB 대기열(prio 순)에서 하나씩 꺼내 처리 (GPU 작업 동시 1개). 자기 DB 연결을 따로 쓴다 (WAL).
    // 대기열이 DB에 있어서 순서를 바꿀 수 있고, 앱을 껐다 켜도 대기 중 작업은 이어서 처리한다
    let (qtx, qrx) = mpsc::channel::<()>();
    {
        let (bus, db) = (bus.clone(), db.clone());
        std::thread::spawn(move || {
            let mut store = Store::open(&db).expect("DB 열기 실패");
            if let Ok(n @ 1..) = store.interrupt_running() {
                eprintln!("[daemon] 지난번 실행 중이던 작업 {n}개를 중단으로 표시");
            }
            let mut w = Worker::new(bus.clone());
            loop {
                let Some((job, lecture, spec)) = store.next_queued().ok().flatten() else {
                    // 대기열이 비었으면 새 작업이 들어올 때까지 잔다
                    if qrx.recv().is_err() {
                        break;
                    }
                    continue;
                };
                // 그사이 취소됐으면(대기 중 취소는 API가 DB에 바로 적는다) 건너뛴다
                if !store.claim_job(job).unwrap_or(false) {
                    continue;
                }
                let spec: JobSpec = match serde_json::from_str(&spec) {
                    Ok(s) => s,
                    Err(e) => {
                        let _ = store.set_job(job, "error", Some(&e.to_string()));
                        continue;
                    }
                };
                let _ = store.set_lecture_status(lecture, "processing");
                match w.run(&mut store, job, lecture, &spec) {
                    Ok(()) => {
                        let _ = store.set_job(job, "done", None);
                        let _ = store.set_lecture_status(lecture, "ready");
                        bus.emit(job, "job", "done", 100.0, "");
                    }
                    Err(_) if bus.cancelled(job) => {
                        let _ = store.set_job(job, "cancelled", None);
                        let _ = store.set_lecture_status(lecture, after_cancel(&store, lecture));
                        bus.emit(job, "job", "error", 0.0, CANCELLED);
                    }
                    Err(err) => {
                        eprintln!("[job {job}] 실패: {err}");
                        let _ = store.set_job(job, "error", Some(&err));
                        let _ = store.set_lecture_status(lecture, "error");
                        bus.emit(job, "job", "error", 0.0, err);
                    }
                }
                bus.cancel.lock().unwrap().remove(&job);
            }
        });
    }

    let store = Store::open(&db).expect("DB 열기 실패");
    // 시험 전날 당기기는 시험을 만들거나 고칠 때 하므로, 그 기능 전에 만든 시험과 그 뒤 복습으로 밀린 카드도 켤 때 한 번 맞춘다
    if let Err(e) = store.pull_before_exams(lecnote_core::unix_now()) {
        eprintln!("[daemon] 시험 전날 당기기 실패: {e}");
    }
    let store = Arc::new(Mutex::new(store));
    let app = App { token: Arc::new(token.clone()), chats: chat::Chats::new(store.clone()), store, queue: qtx, bus };
    let router = Router::new()
        .route("/jobs", post(create_job))
        .route("/jobs/{id}", get(job_status))
        .route("/jobs/{id}/events", get(job_events))
        .route("/jobs/{id}/retry", post(retry_job))
        .route("/jobs/{id}/cancel", post(cancel_job))
        .route("/jobs/recent", get(recent_jobs))
        .route("/jobs/queue", get(job_queue))
        .route("/jobs/{id}/move", post(move_job))
        .route("/models/status", get(models::status))
        .route("/models/download", post(models::download))
        .route("/lectures", get(api::lectures))
        .route("/lectures/{id}", get(lecture_summary))
        .route("/lectures/{id}/outline", get(api::outline))
        .route("/lectures/{id}/reader", get(api::reader))
        .route("/lectures/{id}/media", get(api::media))
        .route("/lectures/{id}/slides", get(api::slides))
        .route("/lectures/{id}/slides/{no}/image", get(api::slide_image))
        .route("/lectures/{id}/slides/{no}/correction", post(api::save_correction))
        .route("/lectures/{id}/slides/{no}/digest", post(api::save_digest))
        .route("/glossary/{subject}", get(api::get_glossary).post(api::add_glossary))
        .route("/classify", post(api::classify_files))
        .route("/chats", get(chat::list).post(chat::create))
        .route("/chats/{id}", get(chat::get).patch(chat::rename).delete(chat::delete))
        .route("/chats/{id}/messages", post(chat::send))
        .route("/chats/{id}/stop", post(chat::stop))
        .route("/chats/{id}/events", get(chat::events))
        .route("/claude/status", get(chat::status))
        .route("/cards", get(cards::list).post(cards::add))
        .route("/cards/{id}", patch(cards::edit).delete(cards::delete))
        .route("/cards/{id}/review", post(cards::review))
        .route("/cards/{id}/undo", post(cards::undo))
        .route("/quizzes", get(quiz::list).post(quiz::add))
        .route("/quizzes/wrong", get(quiz::wrong))
        .route("/progress", get(quiz::progress))
        .route("/exams", get(exams::list).post(exams::add))
        .route("/exams/{id}", patch(exams::update).delete(exams::delete))
        .route("/exams/{id}/cards", get(cards::exam_cards))
        .route("/exams/{id}/questions", get(exams::questions))
        .route("/calendar", get(exams::calendar))
        .route("/notes", get(notes::list).post(notes::add))
        .route("/notes/{id}", get(notes::get).delete(notes::delete))
        .route("/quizzes/{id}", get(quiz::get).delete(quiz::delete))
        .route("/questions/{id}/attempt", post(quiz::attempt))
        .route("/subjects", get(api::subjects).post(api::add_subject))
        .route("/subjects/{id}", patch(api::rename_subject).delete(api::delete_subject))
        .route("/subjects/{id}/limits", patch(api::set_limits))
        .route("/canvas/status", get(canvas::status))
        .route("/canvas/connect", post(canvas::connect))
        .route("/canvas/disconnect", post(canvas::disconnect))
        .route("/canvas/courses", get(canvas::courses))
        .route("/canvas/import", post(canvas::import))
        .route("/subjects/{id}/canvas", patch(canvas::link))
        .route("/subjects/{id}/canvas/sync", post(canvas::sync))
        .route("/subjects/{id}/canvas/items", get(canvas::items))
        .route("/canvas/announcements", get(canvas::recent))
        .route("/subjects/{id}/canvas/files/{file}/download", post(canvas::download))
        .route("/subjects/{id}/canvas/files/{file}/text", get(canvas::file_text))
        .route("/subjects/{id}/canvas/files/{file}/page/{page}", get(canvas::file_page))
        .route("/subjects/{id}/materials", get(materials::list).post(materials::add))
        .route("/materials/{id}", axum::routing::delete(materials::delete))
        .route("/materials/{id}/text", get(materials::text))
        .route("/materials/{id}/page/{page}", get(materials::page))
        .layer(middleware::from_fn_with_state(app.clone(), auth))
        .with_state(app);

    // 포트 0: OS가 남는 포트를 준다. MCP 서버/UI는 daemon.json에서 포트와 토큰을 읽는다.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("바인드 실패");
    let port = listener.local_addr().unwrap().port();
    let info = json!({ "port": port, "token": token, "pid": std::process::id() });
    std::fs::write(home.join("daemon.json"), info.to_string()).expect("daemon.json 쓰기 실패");
    eprintln!("[daemon] 127.0.0.1:{port} (토큰은 {}에 기록)", home.join("daemon.json").display());
    axum::serve(listener, router).await.unwrap();
}

/// 모든 요청에 `Authorization: Bearer <token>` 필수. 같은 PC의 다른 프로그램이 마음대로 부르지 못하게.
async fn auth(State(app): State<App>, req: Request, next: Next) -> Response {
    let ok = req
        .headers()
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.strip_prefix("Bearer ") == Some(app.token.as_str()));
    if ok { next.run(req).await } else { StatusCode::UNAUTHORIZED.into_response() }
}

async fn create_job(State(app): State<App>, Json(spec): Json<JobSpec>) -> Result<Json<Value>, (StatusCode, String)> {
    if !spec.media.is_file() {
        return Err((StatusCode::BAD_REQUEST, format!("미디어 파일 없음: {}", spec.media.display())));
    }
    // 해시(수백 MB 읽기)는 async 스레드를 막지 않게 blocking 풀에서
    let (media, range) = (spec.media.clone(), spec.range);
    let (hash, duration) = tokio::task::spawn_blocking(move || (file_hash(&media), range.map(|r| r.1).or_else(|| probe_duration(&media))))
        .await
        .unwrap();
    let hash = hash.map_err(|x| (StatusCode::INTERNAL_SERVER_ERROR, x.to_string()))?;
    let title = spec.title.clone().unwrap_or_else(|| spec.media.file_stem().unwrap_or_default().to_string_lossy().into_owned());
    let kind = if pipeline::is_video(&spec.media) { "video" } else { "audio" };
    let (lecture, job) = {
        let s = app.store.lock().unwrap();
        let ise = |x: DbError| (StatusCode::INTERNAL_SERVER_ERROR, x.to_string());
        let lecture = s.upsert_lecture(&title, &spec.media.to_string_lossy(), &hash, kind).map_err(ise)?;
        if spec.subject.is_some() {
            s.set_subject(lecture, spec.subject.as_deref()).map_err(ise)?;
        }
        if let Some(d) = duration {
            s.set_duration(lecture, d).map_err(ise)?;
        }
        let spec_json = serde_json::to_string(&spec).map_err(|x| (StatusCode::INTERNAL_SERVER_ERROR, x.to_string()))?;
        (lecture, s.add_job(lecture, &spec_json).map_err(ise)?)
    };
    app.bus.emit(job, "job", "queued", 0.0, "");
    app.queue.send(()).map_err(|_| (StatusCode::SERVICE_UNAVAILABLE, "작업 스레드 종료됨".into()))?;
    // 같은 파일을 다시 넣으면 기존 강의에 붙으므로 실제 제목을 돌려준다
    let title: String = app.store.lock().unwrap().conn.query_row("SELECT title FROM lectures WHERE id = ?1", [lecture], |r| r.get(0)).unwrap_or(title);
    Ok(Json(json!({ "job": job, "lecture": lecture, "title": title })))
}

/// 실패한 작업을 같은 요청으로 다시 큐에 넣는다. 끝난 단계는 캐시로 바로 넘어간다.
async fn retry_job(State(app): State<App>, Path(id): Path<i64>) -> Result<Json<Value>, (StatusCode, String)> {
    let saved = app.store.lock().unwrap().job_spec(id).map_err(|x| (StatusCode::INTERNAL_SERVER_ERROR, x.to_string()))?;
    let (_, spec) = saved.ok_or((StatusCode::NOT_FOUND, "이 작업은 요청 기록이 없어 다시 시도할 수 없습니다. 강의를 다시 추가하세요.".to_string()))?;
    let spec: JobSpec = serde_json::from_str(&spec).map_err(|x| (StatusCode::INTERNAL_SERVER_ERROR, x.to_string()))?;
    create_job(State(app), Json(spec)).await
}

/// 취소한 뒤 회차 상태: 이전 처리 결과가 있으면 그대로 읽을 수 있게 ready, 처음 처리였으면 error(다시 시도)
fn after_cancel(store: &Store, lecture: i64) -> &'static str {
    if store.lecture_has_result(lecture).unwrap_or(false) { "ready" } else { "error" }
}

/// 처리 취소: 대기 중이면 꺼낼 때 건너뛰고, 실행 중이면 음성 인식·단계 사이에서 멈춘다. 이미 끝난 작업은 409
async fn cancel_job(State(app): State<App>, Path(id): Path<i64>) -> Result<Json<Value>, (StatusCode, String)> {
    let row = app.store.lock().unwrap().job_row(id).map_err(|x| (StatusCode::INTERNAL_SERVER_ERROR, x.to_string()))?;
    match row {
        None => Err((StatusCode::NOT_FOUND, "작업 없음".into())),
        // 대기 중이면 바로 취소로 적는다 (작업 스레드는 claim_job에서 건너뜀)
        Some((s, _)) if s == "queued" => {
            let st = app.store.lock().unwrap();
            st.set_job(id, "cancelled", None).map_err(|x| (StatusCode::INTERNAL_SERVER_ERROR, x.to_string()))?;
            if let Some((lecture, _)) = st.job_spec(id).ok().flatten() {
                let _ = st.set_lecture_status(lecture, after_cancel(&st, lecture));
            }
            app.bus.emit(id, "job", "error", 0.0, CANCELLED);
            Ok(Json(json!({ "id": id })))
        }
        Some((s, _)) if s == "running" => {
            app.bus.cancel.lock().unwrap().insert(id);
            Ok(Json(json!({ "id": id })))
        }
        Some(_) => Err((StatusCode::CONFLICT, "이미 끝난 작업입니다.".into())),
    }
}

/// 대기열: 실행 중(단계·진행률 포함) + 대기 중, 처리될 순서대로
async fn job_queue(State(app): State<App>) -> Result<Json<Vec<Value>>, (StatusCode, String)> {
    let rows = app.store.lock().unwrap().queue().map_err(|x| (StatusCode::INTERNAL_SERVER_ERROR, x.to_string()))?;
    let last = app.bus.last.lock().unwrap();
    Ok(Json(
        rows.into_iter()
            .map(|r| {
                let ev = last.get(&r.id).filter(|_| r.status == "running");
                json!({ "id": r.id, "lecture_id": r.lecture_id, "title": r.title, "status": r.status, "stage": ev.map(|e| e.stage), "pct": ev.map(|e| e.pct) })
            })
            .collect(),
    ))
}

#[derive(serde::Deserialize)]
struct MoveReq {
    /// -1 = 한 칸 앞, 1 = 한 칸 뒤, 0 = 맨 앞
    dir: i32,
}

/// 대기 중 작업 순서 바꾸기. 못 움직이면(실행 중·맨 끝) 409
async fn move_job(State(app): State<App>, Path(id): Path<i64>, Json(m): Json<MoveReq>) -> Result<Json<Value>, (StatusCode, String)> {
    let moved = app.store.lock().unwrap().move_job(id, m.dir).map_err(|x| (StatusCode::INTERNAL_SERVER_ERROR, x.to_string()))?;
    if moved { Ok(Json(json!({ "id": id }))) } else { Err((StatusCode::CONFLICT, "더 옮길 수 없습니다.".into())) }
}

#[derive(serde::Deserialize)]
struct RecentQ {
    limit: Option<i64>,
}

/// 끝난 작업 (완료·실패·취소) 최근 먼저. 기본 10개, 최대 50
async fn recent_jobs(State(app): State<App>, axum::extract::Query(q): axum::extract::Query<RecentQ>) -> Result<Json<Vec<lecnote_core::JobRow>>, (StatusCode, String)> {
    let r = app.store.lock().unwrap().recent_jobs(q.limit.unwrap_or(10).clamp(1, 50)).map_err(|x| (StatusCode::INTERNAL_SERVER_ERROR, x.to_string()))?;
    Ok(Json(r))
}

/// 미디어 길이(초). ffprobe 컨테이너 메타데이터만 읽어서 1시간 영상도 수십 ms.
fn probe_duration(p: &std::path::Path) -> Option<f64> {
    let mut cmd = std::process::Command::new("ffprobe");
    // CREATE_NO_WINDOW: 콘솔 없는 daemon이 띄우면 실행마다 CMD 창이 열린다
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000);
    let out = cmd
        .args(["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1"])
        .arg(p)
        .output()
        .ok()?;
    String::from_utf8_lossy(&out.stdout).trim().parse().ok()
}

/// 메모리(이번 daemon 실행)의 마지막 이벤트, 없으면 DB의 작업 상태.
/// DB에 running으로 남아 있는데 메모리에 없으면 daemon이 처리 도중 꺼진 것 → 중단으로 알린다. queued는 계속 대기.
fn current(app: &App, id: i64) -> Option<Ev> {
    if let Some(e) = app.bus.last.lock().unwrap().get(&id).cloned() {
        return Some(e);
    }
    let (status, error) = app.store.lock().unwrap().job_row(id).ok()??;
    let (state, msg) = match status.as_str() {
        "done" => ("done", String::new()),
        "error" => ("error", error.unwrap_or_default()),
        "cancelled" => ("error", CANCELLED.to_string()),
        // 대기열은 DB에 있어서 daemon을 다시 켜도 그대로 기다린다
        "queued" => ("queued", String::new()),
        _ => ("error", "daemon이 처리 도중 종료되어 중단되었습니다.".to_string()),
    };
    Some(Ev { job: id, stage: "job", state, pct: 0.0, msg, t: 0, seq: 0 })
}

async fn job_status(State(app): State<App>, Path(id): Path<i64>) -> Result<Json<Ev>, StatusCode> {
    current(&app, id).map(Json).ok_or(StatusCode::NOT_FOUND)
}

/// 이 작업의 이력(단계 시작/끝, 최신 진행률, 최근 문장)을 먼저 보내고 이후 실시간 이벤트를 흘려보낸다.
/// 구독을 먼저 걸고 이력을 읽어서 사이에 놓치는 이벤트가 없다. 겹치는 건 화면이 seq로 거른다.
async fn job_events(State(app): State<App>, Path(id): Path<i64>) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let live = BroadcastStream::new(app.bus.tx.subscribe()).filter_map(move |r| r.ok().filter(|e: &Ev| e.job == id));
    let past = app.bus.hist.lock().unwrap().get(&id).cloned();
    let first = past.unwrap_or_else(|| current(&app, id).into_iter().collect());
    let s = tokio_stream::iter(first).chain(live).map(|e| Ok(Event::default().json_data(e).expect("직렬화")));
    Sse::new(s).keep_alive(KeepAlive::default())
}

async fn lecture_summary(State(app): State<App>, Path(id): Path<i64>) -> Result<Json<Value>, (StatusCode, String)> {
    let s = app.store.lock().unwrap();
    let q = |sql: &str| s.conn.query_row(sql, [id], |r| r.get::<_, i64>(0)).map_err(|x| (StatusCode::INTERNAL_SERVER_ERROR, x.to_string()));
    let segments = q("SELECT COUNT(*) FROM segments WHERE lecture_id = ?1")?;
    let slides = q("SELECT COUNT(*) FROM slides WHERE lecture_id = ?1")?;
    let matched = q("SELECT COUNT(*) FROM slides WHERE lecture_id = ?1 AND page IS NOT NULL")?;
    let status: String = s
        .conn
        .query_row("SELECT status FROM lectures WHERE id = ?1", [id], |r| r.get(0))
        .map_err(|x| (StatusCode::NOT_FOUND, x.to_string()))?;
    Ok(Json(json!({ "id": id, "status": status, "segments": segments, "slides": slides, "matched": matched })))
}
