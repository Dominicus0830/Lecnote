// bench 출력 두 개(타임스탬프 포함 줄)의 본문만 뽑아 CER을 출력
// 실행: cargo run -p lecnote-stt --release --example cer -- <기준.txt> <비교.txt>

fn body(path: &str) -> String {
    std::fs::read_to_string(path)
        .expect("파일 읽기 실패")
        .lines()
        .filter(|l| !l.trim_start().starts_with('#')) // 정답지의 안내 주석
        .map(|l| l.split_once(']').map_or(l, |(_, t)| t)) // "[  0 - 9040] 본문"
        .collect::<Vec<_>>()
        .join(" ")
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (r, h) = (body(&a[1]), body(&a[2]));
    println!("CER {:.2}%  (기준 {}자)", lecnote_stt::cer(&r, &h) * 100.0, r.chars().filter(|c| c.is_alphanumeric()).count());
}
