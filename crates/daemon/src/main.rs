// lecnote daemon: 127.0.0.1 로컬 HTTP API(랜덤 토큰 인증), 작업 큐(GPU 작업 1개씩), SSE 진행률

mod api;
mod pipeline;

use axum::{
    Json, Router,
    extract::{Path, Request, State},
    http::StatusCode,
    middleware::{self, Next},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::{get, post},
};
use lecnote_core::{DbError, Store, file_hash, home};
use pipeline::{Bus, Ev, JobSpec, Worker};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::{Arc, Mutex, mpsc};
use tokio::sync::broadcast;
use tokio_stream::{Stream, StreamExt, wrappers::BroadcastStream};

#[derive(Clone)]
struct App {
    token: Arc<String>,
    store: Arc<Mutex<Store>>,
    queue: mpsc::Sender<(i64, i64, JobSpec)>,
    bus: Bus,
}

#[tokio::main]
async fn main() {
    let home = home();
    std::fs::create_dir_all(&home).expect("데이터 폴더 생성 실패");
    let db = home.join("library.db");

    let mut raw = [0u8; 32];
    getrandom::fill(&mut raw).expect("OS 난수 실패");
    let token: String = raw.iter().map(|b| format!("{b:02x}")).collect();

    let (tx, _) = broadcast::channel(1024);
    let bus = Bus { tx, last: Arc::new(Mutex::new(HashMap::new())) };

    // 작업 스레드: 큐에서 하나씩 꺼내 처리 (GPU 작업 동시 1개). 자기 DB 연결을 따로 쓴다 (WAL).
    let (qtx, qrx) = mpsc::channel::<(i64, i64, JobSpec)>();
    {
        let (bus, db) = (bus.clone(), db.clone());
        std::thread::spawn(move || {
            let mut store = Store::open(&db).expect("DB 열기 실패");
            let mut w = Worker::new(bus.clone());
            for (job, lecture, spec) in qrx {
                let _ = store.set_job(job, "running", None);
                let _ = store.set_lecture_status(lecture, "processing");
                match w.run(&mut store, job, lecture, &spec) {
                    Ok(()) => {
                        let _ = store.set_job(job, "done", None);
                        let _ = store.set_lecture_status(lecture, "ready");
                        bus.emit(job, "job", "done", 100.0, "");
                    }
                    Err(err) => {
                        eprintln!("[job {job}] 실패: {err}");
                        let _ = store.set_job(job, "error", Some(&err));
                        let _ = store.set_lecture_status(lecture, "error");
                        bus.emit(job, "job", "error", 0.0, err);
                    }
                }
            }
        });
    }

    let app = App { token: Arc::new(token.clone()), store: Arc::new(Mutex::new(Store::open(&db).expect("DB 열기 실패"))), queue: qtx, bus };
    let router = Router::new()
        .route("/jobs", post(create_job))
        .route("/jobs/{id}", get(job_status))
        .route("/jobs/{id}/events", get(job_events))
        .route("/lectures", get(api::lectures))
        .route("/lectures/{id}", get(lecture_summary))
        .route("/lectures/{id}/outline", get(api::outline))
        .route("/lectures/{id}/slides", get(api::slides))
        .route("/lectures/{id}/slides/{no}/image", get(api::slide_image))
        .route("/lectures/{id}/slides/{no}/correction", post(api::save_correction))
        .route("/glossary/{subject}", get(api::get_glossary).post(api::add_glossary))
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
    let media = spec.media.clone();
    let hash = tokio::task::spawn_blocking(move || file_hash(&media))
        .await
        .unwrap()
        .map_err(|x| (StatusCode::INTERNAL_SERVER_ERROR, x.to_string()))?;
    let title = spec.title.clone().unwrap_or_else(|| spec.media.file_stem().unwrap_or_default().to_string_lossy().into_owned());
    let kind = if pipeline::is_video(&spec.media) { "video" } else { "audio" };
    let (lecture, job) = {
        let s = app.store.lock().unwrap();
        let ise = |x: DbError| (StatusCode::INTERNAL_SERVER_ERROR, x.to_string());
        let lecture = s.upsert_lecture(&title, &spec.media.to_string_lossy(), &hash, kind).map_err(ise)?;
        if spec.subject.is_some() {
            s.set_subject(lecture, spec.subject.as_deref()).map_err(ise)?;
        }
        (lecture, s.add_job(lecture).map_err(ise)?)
    };
    app.bus.emit(job, "job", "queued", 0.0, "");
    app.queue.send((job, lecture, spec)).map_err(|_| (StatusCode::SERVICE_UNAVAILABLE, "작업 스레드 종료됨".into()))?;
    Ok(Json(json!({ "job": job, "lecture": lecture })))
}

async fn job_status(State(app): State<App>, Path(id): Path<i64>) -> Result<Json<Ev>, StatusCode> {
    app.bus.last.lock().unwrap().get(&id).cloned().map(Json).ok_or(StatusCode::NOT_FOUND)
}

/// 현재 상태 1건을 먼저 보내고, 이후 이 job의 이벤트만 흘려보낸다.
async fn job_events(State(app): State<App>, Path(id): Path<i64>) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let first = app.bus.last.lock().unwrap().get(&id).cloned();
    let live = BroadcastStream::new(app.bus.tx.subscribe()).filter_map(move |r| r.ok().filter(|e: &Ev| e.job == id));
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
