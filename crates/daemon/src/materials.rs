// 과목 자료: 사용자가 직접 넣은 파일(주차학습에서 받은 강의노트 PDF 등). 데이터 폴더에 사본을 두고 Claude가 글자를 읽는다
use crate::App;
use crate::cards::{Res, bad, ise};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use lecnote_core::{Material, home};
use serde::Deserialize;
use serde_json::{Value, json};

/// Canvas 파일 받기와 같은 한도
const MAX_FILE: u64 = 200 * 1024 * 1024;

pub fn dir(subject: i64) -> std::path::PathBuf {
    home().join("materials").join(subject.to_string())
}

pub async fn list(State(app): State<App>, Path(id): Path<i64>) -> Res<Json<Vec<Material>>> {
    Ok(Json(app.store.lock().unwrap().materials(id).map_err(ise)?))
}

#[derive(Deserialize)]
pub struct AddReq {
    paths: Vec<std::path::PathBuf>,
}

/// 파일을 과목 자료 폴더에 복사해 넣는다 (원본을 옮기거나 지워도 남게). 같은 이름이면 "이름 (2).pdf"
pub async fn add(State(app): State<App>, Path(id): Path<i64>, Json(r): Json<AddReq>) -> Res<Json<Vec<Material>>> {
    let exists: bool = app.store.lock().unwrap().conn.query_row("SELECT EXISTS(SELECT 1 FROM subjects WHERE id = ?1)", [id], |r| r.get(0)).map_err(ise)?;
    if !exists {
        return Err((StatusCode::NOT_FOUND, "과목이 없습니다.".into()));
    }
    let d = dir(id);
    std::fs::create_dir_all(&d).map_err(ise)?;
    let mut added = Vec::new();
    for src in r.paths {
        let meta = std::fs::metadata(&src).map_err(|_| bad(format!("파일을 찾을 수 없습니다: {}", src.display())))?;
        if !meta.is_file() {
            return Err(bad(format!("파일이 아닙니다: {}", src.display())));
        }
        if meta.len() > MAX_FILE {
            return Err(bad("200MB가 넘는 파일은 넣을 수 없습니다."));
        }
        let name = src.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "자료".into());
        let (stem, ext) = match name.rsplit_once('.') {
            Some((s, e)) => (s.to_string(), format!(".{e}")),
            None => (name.clone(), String::new()),
        };
        let mut dest = d.join(&name);
        let mut n = 2;
        while dest.exists() {
            dest = d.join(format!("{stem} ({n}){ext}"));
            n += 1;
        }
        tokio::fs::copy(&src, &dest).await.map_err(|e| bad(format!("복사하지 못했습니다: {e}")))?;
        let s = app.store.lock().unwrap();
        let mid = s.add_material(id, &stem, &dest.to_string_lossy(), meta.len() as i64).map_err(ise)?;
        added.extend(s.material(mid).map_err(ise)?);
    }
    Ok(Json(added))
}

pub async fn delete(State(app): State<App>, Path(id): Path<i64>) -> Res<Json<Value>> {
    let m = app.store.lock().unwrap().material(id).map_err(ise)?.ok_or((StatusCode::NOT_FOUND, "자료가 없습니다.".into()))?;
    app.store.lock().unwrap().delete_material(id).map_err(ise)?;
    // 데이터 폴더 안의 사본만 지운다 (원본은 그대로)
    if std::path::Path::new(&m.path).starts_with(home().join("materials")) {
        let _ = std::fs::remove_file(&m.path);
    }
    Ok(Json(json!({ "id": id })))
}

/// 자료(PDF)의 한 쪽 이미지
pub async fn page(State(app): State<App>, Path((id, page)): Path<(i64, usize)>) -> Result<([(axum::http::header::HeaderName, &'static str); 1], Vec<u8>), (StatusCode, String)> {
    let m = app.store.lock().unwrap().material(id).map_err(ise)?.ok_or((StatusCode::NOT_FOUND, "자료가 없습니다.".into()))?;
    let jpg = tokio::task::spawn_blocking(move || crate::canvas::page_jpeg(std::path::Path::new(&m.path), page)).await.map_err(ise)?.map_err(bad)?;
    Ok(([(axum::http::header::CONTENT_TYPE, "image/jpeg")], jpg))
}

/// 자료의 글자 (Canvas 파일과 같은 추출기)
pub async fn text(State(app): State<App>, Path(id): Path<i64>) -> Res<Json<Value>> {
    let m = app.store.lock().unwrap().material(id).map_err(ise)?.ok_or((StatusCode::NOT_FOUND, "자료가 없습니다.".into()))?;
    let path = m.path.clone();
    let text = tokio::task::spawn_blocking(move || crate::canvas::extract_text(std::path::Path::new(&path))).await.map_err(ise)?.map_err(bad)?;
    let (pages, scanned) = crate::canvas::text_shape(&text);
    Ok(Json(json!({ "title": m.title, "text": text, "pages": pages, "scanned": scanned })))
}
