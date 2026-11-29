// 강의 1개 처리: STT(GPU) ∥ 슬라이드(CPU) → PDF 매칭 → 발화 정렬 → DB. 단계마다 blake3 키 캐시

use lecnote_core::{Cache, SegmentRow, SlideRow, Store, file_hash, home, key};
use lecnote_media::{Crop, Hash, best_match, detect_slides, extract_webp, page_views, scan_frames, similarity, slide_of};
use lecnote_stt::{Segment, Stt};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tokio::sync::broadcast;

/// POST /jobs 본문. 생략한 값은 기본값. 다시 시도용으로 jobs.spec에 JSON으로 저장된다.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct JobSpec {
    pub media: PathBuf,
    pub title: Option<String>,
    /// 과목 (용어집 파일 이름, MCP 범위 subject:<이름>)
    pub subject: Option<String>,
    pub pdfs: Vec<PathBuf>,
    /// (시작초, 길이초). 테스트나 일부 구간만 처리할 때
    pub range: Option<(f64, f64)>,
    pub model: PathBuf,
    pub beam: i32,
    pub lang: String,
    pub glossary: Option<PathBuf>,
    pub crop: Option<[f32; 4]>,
    pub thr: u32,
    pub stable: usize,
    pub sim: f32,
    pub aspect: f32,
    /// 이 점수 미만이면 PDF 쪽 매칭 없음 (M4 실측 0.6)
    pub min_match: f32,
}

impl Default for JobSpec {
    fn default() -> Self {
        Self {
            media: PathBuf::new(),
            title: None,
            subject: None,
            pdfs: vec![],
            range: None,
            model: home().join("models").join("ggml-large-v3.bin"),
            beam: 5,
            lang: "ko".into(),
            glossary: None,
            crop: None,
            thr: 18,
            stable: 3,
            sim: 0.8,
            aspect: 1.4656,
            min_match: 0.6,
        }
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct Ev {
    pub job: i64,
    pub stage: &'static str,
    /// queued | running | progress | cached | done | error
    pub state: &'static str,
    pub pct: f32,
    pub msg: String,
    /// 발생 시각 (유닉스 ms). 화면이 경과 시간을 이 값으로 계산한다.
    pub t: u64,
    /// 이 daemon 안에서 증가하는 번호. 이력 재전송과 실시간 이벤트가 겹칠 때 중복 제거용 (0 = DB에서 복원)
    pub seq: u64,
}

#[derive(Serialize, Deserialize)]
struct SlidesOut {
    cuts: Vec<usize>,
    frames: usize,
    dir: PathBuf,
    /// 슬라이드 끝 프레임 64x64 (매칭 단계 입력)
    thumbs: Vec<Vec<u8>>,
}

/// 슬라이드마다 (PDF 이름, 쪽, 점수, 쪽 텍스트). 점수 미달이면 None.
type MatchOut = Vec<Option<(String, i64, f32, String)>>;

/// 진행 상황을 SSE 구독자와 GET /jobs/{id}에 같이 알린다.
/// 작업별 이력도 들고 있어서 화면을 나갔다 다시 들어와도 단계/시각이 그대로 복원된다.
#[derive(Clone)]
pub struct Bus {
    pub tx: broadcast::Sender<Ev>,
    pub last: Arc<Mutex<HashMap<i64, Ev>>>,
    pub hist: Arc<Mutex<HashMap<i64, Vec<Ev>>>>,
    seq: Arc<std::sync::atomic::AtomicU64>,
    /// 취소를 요청한 작업 (대기 중이면 꺼낼 때 건너뛰고, 실행 중이면 음성 인식·단계 사이에서 멈춘다)
    pub cancel: Arc<Mutex<std::collections::HashSet<i64>>>,
}

/// 취소로 끝난 작업의 에러 문구 (작업 스레드가 상태를 cancelled로 적을 때 이 문구로 가린다)
pub const CANCELLED: &str = "취소했습니다.";

/// 이력 압축: 진행률은 단계마다 최신 1개, 인식 문장은 최근 5개. 나머지(시작/끝/캐시/에러)는 전부.
fn push_hist(v: &mut Vec<Ev>, ev: Ev) {
    match ev.state {
        "progress" => v.retain(|e| !(e.state == "progress" && e.stage == ev.stage)),
        "segment" => {
            let n = v.iter().filter(|e| e.state == "segment").count();
            if n >= 5 {
                let first = v.iter().position(|e| e.state == "segment").unwrap();
                v.remove(first);
            }
        }
        _ => {}
    }
    v.push(ev);
}

impl Bus {
    pub fn new() -> Self {
        Self {
            tx: broadcast::channel(1024).0,
            last: Default::default(),
            hist: Default::default(),
            seq: Default::default(),
            cancel: Default::default(),
        }
    }

    pub fn cancelled(&self, job: i64) -> bool {
        self.cancel.lock().unwrap().contains(&job)
    }

    pub fn emit(&self, job: i64, stage: &'static str, state: &'static str, pct: f32, msg: impl Into<String>) {
        let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
        // STT와 슬라이드 스레드가 동시에 보낸다. 번호 발급·저장·전송을 한 잠금 안에서 해야
        // 구독자에게 번호 순서대로 도착한다 (화면은 이미 본 번호보다 작은 건 버린다).
        let mut hist = self.hist.lock().unwrap();
        let seq = self.seq.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
        let ev = Ev { job, stage, state, pct, msg: msg.into(), t, seq };
        self.last.lock().unwrap().insert(job, ev.clone());
        push_hist(hist.entry(job).or_default(), ev.clone());
        let _ = self.tx.send(ev); // 구독자가 없으면 실패하는데 정상
    }
}

/// 작업 스레드 하나가 들고 있는 상태. 모델은 경로가 바뀔 때만 다시 로드한다.
pub struct Worker {
    pub bus: Bus,
    stt: Option<(PathBuf, Stt)>,
}

/// pdfium.dll 로드 (프로세스당 1번, 두 번째부터는 아무것도 안 함). 작업 스레드와 파일 분류 API가 같이 쓴다.
/// 찾는 순서: LECNOTE_PDFIUM_DIR → <데이터 폴더>/pdfium → daemon과 같은 폴더(설치본에 함께 들어 있음)
pub fn ensure_pdfium() -> Result<(), String> {
    let beside = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf));
    let d = std::env::var_os("LECNOTE_PDFIUM_DIR").map(PathBuf::from).unwrap_or_else(|| {
        let h = home().join("pdfium");
        match beside {
            Some(b) if !h.join("pdfium.dll").is_file() && b.join("pdfium.dll").is_file() => b,
            _ => h,
        }
    });
    lecnote_pdf::init(&d).map_err(|x| format!("pdfium 로드 실패 ({}): {x}", d.display()))
}

const VIDEO: [&str; 4] = ["mp4", "mkv", "webm", "mov"];

pub fn is_video(p: &Path) -> bool {
    p.extension().and_then(|e| e.to_str()).is_some_and(|e| VIDEO.contains(&e.to_ascii_lowercase().as_str()))
}

/// 모델 파일은 3GB라 내용 해시 대신 이름+크기 (다른 모델이면 크기가 다르다)
fn file_tag(p: &Path) -> String {
    let len = std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
    format!("{}:{len}", p.file_name().unwrap_or_default().to_string_lossy())
}

impl Worker {
    pub fn new(bus: Bus) -> Self {
        Self { bus, stt: None }
    }

    pub fn run(&mut self, store: &mut Store, job: i64, lecture: i64, spec: &JobSpec) -> Result<(), String> {
        let e = |x: &dyn std::fmt::Display| x.to_string();
        let bus = self.bus.clone();
        let t0 = Instant::now();
        let hash = file_hash(&spec.media).map_err(|x| e(&x))?;
        let range = format!("{:?}", spec.range);
        let dir = home().join("lectures").join(lecture.to_string());
        let cache = Cache { dir: dir.join("cache") };
        let video = is_video(&spec.media);
        let glossary = match &spec.glossary {
            Some(p) => Some(lecnote_stt::glossary_prompt(&std::fs::read_to_string(p).map_err(|x| e(&x))?)),
            None => None,
        };

        if bus.cancelled(job) {
            return Err(CANCELLED.into());
        }
        let stt_key = key(&[&hash, &range, &file_tag(&spec.model), &spec.beam.to_string(), &spec.lang, glossary.as_deref().unwrap_or("")]);
        let slides_key = key(&[&hash, &range, &format!("{:?}", spec.crop), &spec.thr.to_string(), &spec.stable.to_string(), &spec.sim.to_string()]);

        // 모델 로드는 scope 밖에서 (&mut self 필요). 캐시에 있으면 로드 자체를 건너뛴다.
        let stt_cached: Option<Vec<Segment>> = cache.get("stt", &stt_key);
        if stt_cached.is_none() && self.stt.as_ref().map(|(p, _)| p) != Some(&spec.model) {
            if !spec.model.is_file() {
                return Err(format!("음성 인식 모델이 없습니다. {} 에 ggml-large-v3.bin을 두세요.", spec.model.display()));
            }
            // 모델 로드는 "오디오(준비)"로 보여서 음성 인식 시간이 실제 인식부터 재지게 한다
            bus.emit(job, "audio", "running", 0.0, "모델 준비");
            let s = Stt::load(&spec.model, 0).map_err(|x| e(&x))?;
            self.stt = Some((spec.model.clone(), s));
        }
        let stt = self.stt.as_ref().map(|(_, s)| s);

        // A(GPU 음성 인식)와 B(CPU 슬라이드 감지)를 동시에 돌린다. 전체 시간 ≈ 음성 인식 시간.
        let (segs, slides) = std::thread::scope(|sc| {
            let a = sc.spawn(|| -> Result<Vec<Segment>, String> {
                if let Some(s) = stt_cached {
                    // 인식 결과가 캐시에 있으면 오디오 추출도 건너뛴다
                    bus.emit(job, "audio", "cached", 100.0, "");
                    bus.emit(job, "stt", "cached", 100.0, format!("세그먼트 {}", s.len()));
                    return Ok(s);
                }
                let t = Instant::now();
                bus.emit(job, "audio", "running", 0.0, "오디오 추출");
                let pcm = lecnote_stt::decode_pcm(&spec.media, spec.range).map_err(|x| e(&x))?;
                bus.emit(job, "audio", "done", 100.0, format!("{:.0}초", pcm.len() as f64 / 16000.0));
                bus.emit(job, "stt", "running", 0.0, "인식");
                let (b2, b3, job2) = (bus.clone(), bus.clone(), job);
                let s = stt
                    .expect("위에서 로드")
                    .transcribe(
                        &pcm,
                        &spec.lang,
                        spec.beam,
                        glossary.as_deref(),
                        move |p| b2.emit(job2, "stt", "progress", p as f32, ""),
                        // 처리 중 화면의 "인식된 문장 최근 5줄" (PROMPT 5.2 ③). pct 자리에 시작 초.
                        move |ms, text| b3.emit(job2, "stt", "segment", ms as f32 / 1000.0, text),
                        {
                            let b4 = bus.clone();
                            move || b4.cancelled(job2)
                        },
                    )
                    .map_err(|x| e(&x))?;
                cache.put("stt", &stt_key, &s).map_err(|x| e(&x))?;
                bus.emit(job, "stt", "done", 100.0, format!("세그먼트 {}, {:.1}s", s.len(), t.elapsed().as_secs_f64()));
                Ok(s)
            });
            let b = sc.spawn(|| -> Result<Option<SlidesOut>, String> {
                if !video {
                    return Ok(None);
                }
                if let Some(s) = cache.get::<SlidesOut>("slides", &slides_key) {
                    bus.emit(job, "slides", "cached", 100.0, format!("슬라이드 {}", s.cuts.len()));
                    return Ok(Some(s));
                }
                let t = Instant::now();
                bus.emit(job, "slides", "running", 0.0, "프레임 스캔");
                let crop = spec.crop.map(|c| Crop { x: c[0], y: c[1], w: c[2], h: c[3] });
                let f = scan_frames(&spec.media, 1.0, crop, spec.range).map_err(|x| e(&x))?;
                let h: Vec<Hash> = f.iter().map(|x| x.hash).collect();
                let cuts = detect_slides(&h, spec.thr, spec.stable, |i, j| similarity(&f[i].thumb, &f[j].thumb) >= spec.sim);
                bus.emit(job, "slides", "progress", 50.0, format!("슬라이드 {}장 이미지 추출", cuts.len()));
                let img_dir = dir.join(format!("slides-{slides_key}"));
                std::fs::create_dir_all(&img_dir).map_err(|x| e(&x))?;
                let ss = spec.range.map_or(0.0, |r| r.0);
                let mut thumbs = Vec::new();
                for (n, (s, end)) in cuts.iter().zip(cuts.iter().skip(1).chain([&f.len()])).enumerate() {
                    let at = end.saturating_sub(1).max(*s); // 필기가 가장 많이 쌓인 끝 프레임
                    extract_webp(&spec.media, ss + at as f64, 1280, &img_dir.join(format!("{:04}.webp", n + 1))).map_err(|x| e(&x))?;
                    thumbs.push(f[at].thumb.to_vec());
                }
                let out = SlidesOut { cuts, frames: f.len(), dir: img_dir, thumbs };
                cache.put("slides", &slides_key, &out).map_err(|x| e(&x))?;
                bus.emit(job, "slides", "done", 100.0, format!("슬라이드 {}, {:.1}s", out.cuts.len(), t.elapsed().as_secs_f64()));
                Ok(Some(out))
            });
            (a.join().expect("stt 스레드 패닉"), b.join().expect("slides 스레드 패닉"))
        });
        // 음성 인식이 취소로 멈췄으면 whisper 에러 대신 취소로 알린다
        if bus.cancelled(job) {
            return Err(CANCELLED.into());
        }
        let (segs, slides) = (segs?, slides?);

        // PDF 매칭: 슬라이드 결과 + PDF 내용이 키. 슬라이드 설정이 바뀌면 같이 다시 돈다.
        let matched: MatchOut = match (&slides, spec.pdfs.is_empty()) {
            (Some(sl), false) => {
                let mut parts = vec![slides_key.clone(), spec.aspect.to_string(), spec.min_match.to_string()];
                for p in &spec.pdfs {
                    parts.push(file_hash(p).map_err(|x| e(&x))?);
                }
                let mkey = key(&parts.iter().map(String::as_str).collect::<Vec<_>>());
                if let Some(m) = cache.get::<MatchOut>("match", &mkey) {
                    bus.emit(job, "match", "cached", 100.0, "");
                    m
                } else {
                    let t = Instant::now();
                    bus.emit(job, "match", "running", 0.0, "PDF 렌더링");
                    ensure_pdfium()?;
                    // label: 후보 화면 → (PDF 이름, 쪽, 쪽 텍스트 인덱스)
                    let (mut label, mut cands, mut texts) = (Vec::new(), Vec::new(), Vec::new());
                    for p in &spec.pdfs {
                        let name = p.file_name().unwrap_or_default().to_string_lossy().into_owned();
                        for (i, pg) in lecnote_pdf::load(p, 512).map_err(|x| e(&x))?.iter().enumerate() {
                            texts.push(pg.text.clone());
                            for th in page_views(&pg.gray, pg.w, pg.h, spec.aspect) {
                                label.push((name.clone(), i as i64 + 1, texts.len() - 1));
                                cands.push(th);
                            }
                        }
                    }
                    let mut m: MatchOut = Vec::new();
                    for (k, th) in sl.thumbs.iter().enumerate() {
                        if bus.cancelled(job) {
                            return Err(CANCELLED.into());
                        }
                        let arr: &[u8; 4096] = th.as_slice().try_into().map_err(|_| "썸네일 크기 오류".to_string())?;
                        m.push(
                            best_match(arr, &cands)
                                .filter(|(_, s)| *s >= spec.min_match)
                                .map(|(i, s)| (label[i].0.clone(), label[i].1, s, texts[label[i].2].clone())),
                        );
                        bus.emit(job, "match", "progress", 100.0 * (k + 1) as f32 / sl.thumbs.len() as f32, "");
                    }
                    cache.put("match", &mkey, &m).map_err(|x| e(&x))?;
                    bus.emit(job, "match", "done", 100.0, format!("{:.1}s", t.elapsed().as_secs_f64()));
                    m
                }
            }
            _ => vec![],
        };

        // 정렬: 발화 시작 시각이 속한 슬라이드 구간. 계산이 가벼워 캐시하지 않는다.
        let seg_rows: Vec<SegmentRow> = segs
            .iter()
            .map(|s| SegmentRow {
                start_ms: s.start_ms,
                end_ms: s.end_ms,
                raw_text: s.text.clone(),
                words_json: serde_json::to_string(&s.words).unwrap_or_default(),
                slide_idx: slides.as_ref().map(|sl| slide_of(&sl.cuts, s.start_ms as f64 / 1000.0) as i64),
            })
            .collect();
        let slide_rows: Vec<SlideRow> = slides
            .as_ref()
            .map(|sl| {
                sl.cuts
                    .iter()
                    .zip(sl.cuts.iter().skip(1).chain([&sl.frames]))
                    .enumerate()
                    .map(|(n, (s, end))| {
                        let m = matched.get(n).cloned().flatten();
                        SlideRow {
                            start_s: *s as f64,
                            end_s: *end as f64,
                            image: Some(sl.dir.join(format!("{:04}.webp", n + 1)).to_string_lossy().into_owned()),
                            pdf: m.as_ref().map(|x| x.0.clone()),
                            page: m.as_ref().map(|x| x.1),
                            score: m.as_ref().map(|x| x.2 as f64),
                            text: m.as_ref().map(|x| x.3.clone()),
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();
        store.replace_results(lecture, &seg_rows, &slide_rows).map_err(|x| e(&x))?;
        // 총 시간은 화면이 이벤트 시각으로 계산해 mono로 보여 준다
        let _ = t0;
        let slides_txt = if video { format!(" · 슬라이드 {}장", slide_rows.len()) } else { String::new() };
        bus.emit(job, "align", "done", 100.0, format!("발화 {}개{slides_txt}", seg_rows.len()));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_by_extension() {
        assert!(is_video(Path::new("a.MP4")));
        assert!(!is_video(Path::new("a.mp3")));
    }

    #[test]
    fn hist_keeps_latest_progress_and_last_five_segments() {
        let ev = |stage, state, pct| Ev { job: 1, stage, state, pct, msg: String::new(), t: 0, seq: 0 };
        let mut v = Vec::new();
        push_hist(&mut v, ev("stt", "running", 0.0));
        for p in [10.0, 20.0, 30.0] {
            push_hist(&mut v, ev("stt", "progress", p));
        }
        for i in 0..7 {
            push_hist(&mut v, ev("stt", "segment", i as f32));
        }
        push_hist(&mut v, ev("slides", "progress", 50.0));
        let prog: Vec<_> = v.iter().filter(|e| e.state == "progress").map(|e| (e.stage, e.pct)).collect();
        assert_eq!(prog, [("stt", 30.0), ("slides", 50.0)]);
        let segs: Vec<f32> = v.iter().filter(|e| e.state == "segment").map(|e| e.pct).collect();
        assert_eq!(segs, [2.0, 3.0, 4.0, 5.0, 6.0]);
        assert_eq!(v[0].state, "running"); // 시작 이벤트(시각)는 남는다
    }

    #[test]
    fn spec_defaults_fill_missing() {
        let s: JobSpec = serde_json::from_str(r#"{"media":"x.mp4","sim":0.9}"#).unwrap();
        assert_eq!((s.beam, s.sim, s.thr), (5, 0.9, 18));
    }
}
