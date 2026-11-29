// 주차학습(학교 학습 도구 LearningX)의 강의노트 파일: Canvas 토큰으로 외부 도구를 과목 메뉴 단위로 실행(세션 없는 실행)해 LearningX 접속을 얻고,
// 주차 목록에서 commons 문서 파일을 찾아 받기 주소를 만든다. 접속 쿠키·서명은 메모리에서만 쓰고 저장·응답하지 않는다
use lecnote_core::CanvasItem;
use serde_json::Value;
use std::collections::BTreeMap;

const COMMONS: &str = "https://commons.khu.ac.kr";

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap_or_default()
}

fn unescape(s: &str) -> String {
    s.replace("&amp;", "&").replace("&quot;", "\"").replace("&#39;", "'").replace("&lt;", "<").replace("&gt;", ">")
}

/// HTML 속 첫 form의 action과 input(name=value) 목록 (LTI 실행 폼)
pub fn parse_form(html: &str) -> Option<(String, Vec<(String, String)>)> {
    let f = html.find("<form")?;
    let attr = |tag: &str, name: &str| -> Option<String> {
        let k = format!("{name}=\"");
        let i = tag.find(&k)? + k.len();
        Some(unescape(&tag[i..i + tag[i..].find('"')?]))
    };
    let ftag = &html[f..f + html[f..].find('>')?];
    let action = attr(ftag, "action")?;
    let mut inputs = Vec::new();
    let mut rest = &html[f..];
    while let Some(i) = rest.find("<input") {
        let end = rest[i..].find('>').map(|e| i + e).unwrap_or(rest.len());
        let tag = &rest[i..end];
        if let Some(n) = attr(tag, "name") {
            inputs.push((n, attr(tag, "value").unwrap_or_default()));
        }
        rest = &rest[end..];
    }
    Some((action, inputs))
}

/// application/x-www-form-urlencoded 값 (reqwest form 기능 없이)
fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'*' => (b as char).to_string(),
            b' ' => "+".into(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn keep_cookies(r: &reqwest::Response, jar: &mut BTreeMap<String, String>) {
    for v in r.headers().get_all("set-cookie") {
        let nv = v.to_str().unwrap_or("").split(';').next().unwrap_or("");
        if let Some((n, val)) = nv.split_once('=') {
            jar.insert(n.trim().to_string(), val.trim().to_string());
        }
    }
}

fn cookie_header(jar: &BTreeMap<String, String>) -> String {
    jar.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("; ")
}

/// LearningX 접속: 과목 메뉴로 외부 도구를 실행한다(주차 항목 보기로 실행하면 열람·출석 기록에 닿을 수 있어 피함).
/// 돌려주는 것은 (xn_api_token, 쿠키) — 이 동기화 동안만 쓴다
async fn session(course: i64, tool_id: i64) -> Result<(String, BTreeMap<String, String>), String> {
    let base = crate::canvas::base();
    let launch = crate::canvas::get_all(&format!("/api/v1/courses/{course}/external_tools/sessionless_launch?id={tool_id}")).await?;
    let url = launch.first().and_then(|v| v["url"].as_str()).ok_or("주차학습 실행 주소를 받지 못했습니다.")?.to_string();
    // 실행 주소는 Canvas 페이지(같은 출처). 토큰 없이 열린다 (주소 자체에 일회용 확인값이 있음)
    if !crate::canvas::same_origin(&url, &base) {
        return Err("주차학습 실행 주소가 Canvas 밖입니다.".into());
    }
    let c = client();
    let mut jar = BTreeMap::new();
    let r = c.get(&url).send().await.map_err(|e| format!("주차학습 실행 실패: {e}"))?;
    keep_cookies(&r, &mut jar);
    let html = r.text().await.unwrap_or_default();
    let (action, inputs) = parse_form(&html).ok_or("주차학습 실행 폼을 찾지 못했습니다.")?;
    // LTI 폼(이름·학번 포함)은 같은 학교 주소(LearningX)로만 보낸다
    if !crate::canvas::same_origin(&action, &base) {
        return Err("주차학습 실행 폼이 Canvas 밖으로 갑니다.".into());
    }
    let body = inputs.iter().map(|(n, v)| format!("{}={}", enc(n), enc(v))).collect::<Vec<_>>().join("&");
    let r = c
        .post(&action)
        .header("cookie", cookie_header(&jar))
        .header("content-type", "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(|e| format!("주차학습 접속 실패: {e}"))?;
    keep_cookies(&r, &mut jar);
    let xn = jar.get("xn_api_token").cloned().ok_or("주차학습 접속 정보를 받지 못했습니다.")?;
    Ok((xn, jar))
}

/// 주차학습의 문서 파일(강의노트 PDF 등). 동영상은 뺀다. canvas_id는 Canvas 파일 id와 겹치지 않게 -(LearningX 항목 id)
pub async fn lecture_files(course: i64, tool_id: i64) -> Result<Vec<CanvasItem>, String> {
    let (xn, jar) = session(course, tool_id).await?;
    let c = client();
    let url = format!("{}/learningx/api/v1/courses/{course}/modules?include_detail=true", crate::canvas::base());
    let r = c.get(&url).bearer_auth(&xn).header("cookie", cookie_header(&jar)).send().await.map_err(|e| format!("주차학습 목록 실패: {e}"))?;
    if !r.status().is_success() {
        return Err(format!("주차학습 목록 실패 ({})", r.status()));
    }
    let weeks: Value = r.json().await.map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for w in weeks.as_array().into_iter().flatten() {
        let week = w["title"].as_str().unwrap_or("주차");
        for it in w["module_items"].as_array().into_iter().flatten() {
            let cd = &it["content_data"];
            let d = &cd["item_content_data"];
            // commons 문서만 (동영상·외부 링크는 뺀다). 게시되지 않은 항목은 건너뜀
            if cd["item_content_type"] != "commons" || d["content_type"] == "movie" || d["file_name"].as_str().is_none() || it["published"] == false {
                continue;
            }
            let (Some(item_id), Some(cid)) = (cd["item_id"].as_i64(), d["content_id"].as_str()) else { continue };
            let Some(dl) = download_url(&c, cid).await else { continue };
            out.push(CanvasItem {
                kind: "file".into(),
                canvas_id: -item_id,
                title: d["file_name"].as_str().unwrap_or("").to_string(),
                body: format!("주차학습 {week}"),
                at: d["updated_at"].as_str().map(str::to_string),
                due_at: None,
                url: Some(dl),
                // 목록의 크기는 변환본 기준이라 실제 원본과 다르다 → 비워 둔다
                size: None,
                local_path: None,
            });
        }
    }
    Ok(out)
}

/// commons 콘텐츠 정보(content.php)의 원본 받기 주소. commons는 로그인 없이 열린다
async fn download_url(c: &reqwest::Client, cid: &str) -> Option<String> {
    if !cid.chars().all(|ch| ch.is_ascii_alphanumeric()) {
        return None;
    }
    let xml = c.get(format!("{COMMONS}/viewer/ssplayer/uniplayer_support/content.php?content_id={cid}")).send().await.ok()?.text().await.ok()?;
    let uri = unescape(xml.split("<content_download_uri>").nth(1)?.split("</content_download_uri>").next()?);
    uri.starts_with('/').then(|| format!("{COMMONS}{uri}"))
}

#[cfg(test)]
mod tests {
    #[test]
    fn lti_form_is_read() {
        let h = r#"<form action="https://khcanvas.khu.ac.kr/learningx/lti/lecture_attendance/course_menu?a=1&amp;b=2" method="POST"><input type="hidden" name="oauth_nonce" value="x&amp;y"/><input name="roles" value="Learner"><input type="submit"></form>"#;
        let (a, i) = super::parse_form(h).unwrap();
        assert_eq!(a, "https://khcanvas.khu.ac.kr/learningx/lti/lecture_attendance/course_menu?a=1&b=2");
        assert_eq!(i, [("oauth_nonce".to_string(), "x&y".to_string()), ("roles".to_string(), "Learner".to_string())]);
        assert_eq!(super::enc("a b&c=한"), "a+b%26c%3D%ED%95%9C");
    }
}
