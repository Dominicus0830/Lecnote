// lecnote 데이터 폴더, SQLite 스토어, 단계별 결과 캐시(blake3 키)

use rusqlite::{Connection, OptionalExtension, params};
pub use rusqlite::Error as DbError;
use serde::{Serialize, de::DeserializeOwned};
use std::path::{Path, PathBuf};

/// 데이터 폴더: `LECNOTE_HOME` 또는 `%APPDATA%\lecnote`
pub fn home() -> PathBuf {
    std::env::var_os("LECNOTE_HOME").map(PathBuf::from).unwrap_or_else(|| {
        PathBuf::from(std::env::var_os("APPDATA").expect("APPDATA 없음")).join("lecnote")
    })
}

/// 파일 내용 해시 (hex). 1GB 미만 강의 영상은 mmap + rayon으로 1초 안쪽.
pub fn file_hash(p: &Path) -> std::io::Result<String> {
    let mut h = blake3::Hasher::new();
    h.update_mmap_rayon(p)?;
    Ok(h.finalize().to_hex().to_string())
}

/// 단계 캐시 키: 입력 해시 + 그 단계에 영향을 주는 설정값들. 구분자로 0바이트를 넣어 "ab"+"c" ≠ "a"+"bc".
pub fn key(parts: &[&str]) -> String {
    let mut h = blake3::Hasher::new();
    for p in parts {
        h.update(p.as_bytes());
        h.update(&[0]);
    }
    h.finalize().to_hex()[..32].to_string()
}

/// `<dir>/<stage>-<key>.json` 파일 캐시. 설정이 바뀐 단계만 키가 달라져 다시 실행된다.
pub struct Cache {
    pub dir: PathBuf,
}

impl Cache {
    fn path(&self, stage: &str, key: &str) -> PathBuf {
        self.dir.join(format!("{stage}-{key}.json"))
    }

    pub fn get<T: DeserializeOwned>(&self, stage: &str, key: &str) -> Option<T> {
        let b = std::fs::read(self.path(stage, key)).ok()?;
        serde_json::from_slice(&b).ok()
    }

    /// 임시 파일에 쓰고 rename → 중간에 죽어도 반쯤 쓴 캐시가 남지 않는다.
    pub fn put<T: Serialize>(&self, stage: &str, key: &str, v: &T) -> std::io::Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        let (p, tmp) = (self.path(stage, key), self.dir.join(format!("{stage}-{key}.tmp")));
        std::fs::write(&tmp, serde_json::to_vec(v)?)?;
        std::fs::rename(tmp, p)
    }
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS lectures (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, media_path TEXT NOT NULL, media_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY, lecture_id INTEGER NOT NULL REFERENCES lectures(id), status TEXT NOT NULL,
  error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS segments (
  lecture_id INTEGER NOT NULL REFERENCES lectures(id), idx INTEGER NOT NULL, start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL, raw_text TEXT NOT NULL, words_json TEXT NOT NULL, slide_idx INTEGER,
  PRIMARY KEY (lecture_id, idx));
CREATE TABLE IF NOT EXISTS slides (
  lecture_id INTEGER NOT NULL REFERENCES lectures(id), idx INTEGER NOT NULL, start_s REAL NOT NULL, end_s REAL NOT NULL,
  image TEXT, pdf TEXT, page INTEGER, score REAL, PRIMARY KEY (lecture_id, idx));
";

pub struct Store {
    pub conn: Connection,
}

/// SQLITE_BUSY면 50ms 쉬고 다시, 최대 100번(5초).
fn retry_busy<T>(mut f: impl FnMut() -> rusqlite::Result<T>) -> rusqlite::Result<T> {
    for _ in 0..100 {
        match f() {
            Err(rusqlite::Error::SqliteFailure(e, _)) if e.code == rusqlite::ErrorCode::DatabaseBusy => {
                std::thread::sleep(std::time::Duration::from_millis(50))
            }
            r => return r,
        }
    }
    f()
}

pub struct SegmentRow {
    pub start_ms: i64,
    pub end_ms: i64,
    pub raw_text: String,
    pub words_json: String,
    pub slide_idx: Option<i64>,
}

pub struct SlideRow {
    pub start_s: f64,
    pub end_s: f64,
    pub image: Option<String>,
    pub pdf: Option<String>,
    pub page: Option<i64>,
    pub score: Option<f64>,
}

impl Store {
    /// WAL: daemon이 쓰는 동안 MCP/UI가 읽어도 막히지 않는다.
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        // daemon 작업 스레드, HTTP 핸들러, MCP/UI가 같은 파일을 동시에 연다. 잠겨 있으면 바로 실패하지 말고 기다린다.
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        // WAL 전환/테이블 생성은 읽기→쓰기 잠금 승격이라 여러 연결이 동시에 하면 SQLite가 교착을 피하려고
        // busy handler 없이 즉시 BUSY를 돌려준다. 그래서 이 두 단계만 짧게 재시도한다.
        retry_busy(|| conn.pragma_update(None, "journal_mode", "WAL"))?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        retry_busy(|| conn.execute_batch(SCHEMA))?;
        Ok(Self { conn })
    }

    /// 같은 파일(해시)이면 기존 강의 id를 돌려준다 → 캐시를 그대로 다시 쓴다.
    pub fn upsert_lecture(&self, title: &str, media: &str, hash: &str, kind: &str) -> rusqlite::Result<i64> {
        if let Some(id) = self
            .conn
            .query_row("SELECT id FROM lectures WHERE media_hash = ?1", [hash], |r| r.get(0))
            .optional()?
        {
            self.conn.execute("UPDATE lectures SET media_path = ?1 WHERE id = ?2", params![media, id])?;
            return Ok(id);
        }
        self.conn.execute(
            "INSERT INTO lectures (title, media_path, media_hash, kind, status) VALUES (?1, ?2, ?3, ?4, 'new')",
            params![title, media, hash, kind],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn set_lecture_status(&self, id: i64, status: &str) -> rusqlite::Result<()> {
        self.conn.execute("UPDATE lectures SET status = ?1 WHERE id = ?2", params![status, id]).map(|_| ())
    }

    pub fn add_job(&self, lecture_id: i64) -> rusqlite::Result<i64> {
        self.conn.execute("INSERT INTO jobs (lecture_id, status) VALUES (?1, 'queued')", [lecture_id])?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn set_job(&self, id: i64, status: &str, error: Option<&str>) -> rusqlite::Result<()> {
        self.conn
            .execute(
                "UPDATE jobs SET status = ?1, error = ?2, updated_at = datetime('now') WHERE id = ?3",
                params![status, error, id],
            )
            .map(|_| ())
    }

    /// 한 강의의 발화/슬라이드를 통째로 바꾼다 (트랜잭션 1번).
    pub fn replace_results(&mut self, lecture_id: i64, segs: &[SegmentRow], slides: &[SlideRow]) -> rusqlite::Result<()> {
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM segments WHERE lecture_id = ?1", [lecture_id])?;
        tx.execute("DELETE FROM slides WHERE lecture_id = ?1", [lecture_id])?;
        {
            let mut st = tx.prepare(
                "INSERT INTO segments (lecture_id, idx, start_ms, end_ms, raw_text, words_json, slide_idx) VALUES (?1,?2,?3,?4,?5,?6,?7)",
            )?;
            for (i, s) in segs.iter().enumerate() {
                st.execute(params![lecture_id, i as i64, s.start_ms, s.end_ms, s.raw_text, s.words_json, s.slide_idx])?;
            }
            let mut st = tx.prepare(
                "INSERT INTO slides (lecture_id, idx, start_s, end_s, image, pdf, page, score) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
            )?;
            for (i, s) in slides.iter().enumerate() {
                st.execute(params![lecture_id, i as i64, s.start_s, s.end_s, s.image, s.pdf, s.page, s.score])?;
            }
        }
        tx.commit()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_separates_parts() {
        assert_ne!(key(&["ab", "c"]), key(&["a", "bc"]));
        assert_eq!(key(&["x", "1"]), key(&["x", "1"]));
    }

    #[test]
    fn cache_roundtrip_and_miss() {
        let dir = std::env::temp_dir().join(format!("lecnote-cache-test-{}", std::process::id()));
        let c = Cache { dir: dir.clone() };
        assert_eq!(c.get::<Vec<u32>>("stt", "k1"), None);
        c.put("stt", "k1", &vec![1u32, 2]).unwrap();
        assert_eq!(c.get::<Vec<u32>>("stt", "k1"), Some(vec![1, 2]));
        assert_eq!(c.get::<Vec<u32>>("stt", "k2"), None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn concurrent_open_waits_instead_of_locked() {
        let p = std::env::temp_dir().join(format!("lecnote-db-test-{}.db", std::process::id()));
        let hs: Vec<_> = (0..8).map(|_| {
            let p = p.clone();
            std::thread::spawn(move || Store::open(&p).map(|_| ()))
        }).collect();
        for h in hs {
            h.join().unwrap().expect("동시에 열어도 성공해야 함");
        }
        for ext in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{ext}", p.display()));
        }
    }

    #[test]
    fn same_media_hash_reuses_lecture() {
        let s = Store::open(Path::new(":memory:")).unwrap();
        let a = s.upsert_lecture("t", "C:/a.mp4", "h1", "video").unwrap();
        let b = s.upsert_lecture("t", "D:/moved.mp4", "h1", "video").unwrap();
        let c = s.upsert_lecture("t2", "C:/b.mp4", "h2", "video").unwrap();
        assert_eq!(a, b);
        assert_ne!(a, c);
    }
}
