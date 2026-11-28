// FSRS-5 간격 복습 스케줄러: 기억 안정성(S)·난이도(D)로 다음 복습 시각을 계산한다. 기본 가중치, 목표 기억률 90%

/// 평가: 1 다시 / 2 어려움 / 3 알맞음 / 4 쉬움
pub type Rating = u8;

/// FSRS-5 기본 가중치 (open-spaced-repetition 기본값)
const W: [f64; 19] = [
    0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698,
    0.2315, 2.9898, 0.51655, 0.6621,
];
const DECAY: f64 = -0.5;
const FACTOR: f64 = 19.0 / 81.0;
/// 목표 기억률. 이 값이면 다음 간격(일) = 안정성
const RETENTION: f64 = 0.9;
/// "다시"를 누른 카드는 같은 복습 안에서 10분 뒤 다시 나온다
pub const RELEARN_SECS: i64 = 600;
const DAY: f64 = 86_400.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Memory {
    pub stability: f64,
    pub difficulty: f64,
}

fn clamp_d(d: f64) -> f64 {
    d.clamp(1.0, 10.0)
}

fn init_d(g: Rating) -> f64 {
    W[4] - (W[5] * (g as f64 - 1.0)).exp() + 1.0
}

/// 경과 `days` 뒤 기억할 확률
pub fn retrievability(days: f64, s: f64) -> f64 {
    (1.0 + FACTOR * days / s).powf(DECAY)
}

/// 평가 뒤 새 기억 상태. `prev`가 None이면 처음 보는 카드, `days`는 지난 복습부터 흐른 일수
pub fn next(prev: Option<Memory>, days: f64, g: Rating) -> Memory {
    let g = g.clamp(1, 4);
    let Some(m) = prev else {
        return Memory { stability: W[g as usize - 1], difficulty: clamp_d(init_d(g)) };
    };
    let gf = g as f64;
    let d = {
        let delta = -W[6] * (gf - 3.0);
        let d = m.difficulty + delta * (10.0 - m.difficulty) / 9.0;
        clamp_d(W[7] * init_d(4) + (1.0 - W[7]) * d)
    };
    let s = if days < 1.0 {
        // 같은 날 다시 본 경우 (FSRS-5 단기 공식)
        m.stability * (W[17] * (gf - 3.0 + W[18])).exp()
    } else {
        let r = retrievability(days, m.stability);
        if g == 1 {
            let f = W[11] * m.difficulty.powf(-W[12]) * ((m.stability + 1.0).powf(W[13]) - 1.0) * (W[14] * (1.0 - r)).exp();
            f.min(m.stability)
        } else {
            let hard = if g == 2 { W[15] } else { 1.0 };
            let easy = if g == 4 { W[16] } else { 1.0 };
            m.stability
                * ((W[8]).exp() * (11.0 - m.difficulty) * m.stability.powf(-W[9]) * ((W[10] * (1.0 - r)).exp() - 1.0) * hard * easy + 1.0)
        }
    };
    Memory { stability: s.clamp(0.01, 36_500.0), difficulty: d }
}

/// 다음 복습까지 초. "다시"는 10분, 나머지는 목표 기억률에 맞춘 일수(최소 1일)
pub fn interval_secs(m: Memory, g: Rating) -> i64 {
    if g <= 1 {
        return RELEARN_SECS;
    }
    let days = m.stability / FACTOR * (RETENTION.powf(1.0 / DECAY) - 1.0);
    (days.round().clamp(1.0, 36_500.0) * DAY) as i64
}

/// 평가 → (새 상태, 다음 복습까지 초)
pub fn schedule(prev: Option<Memory>, elapsed_secs: i64, g: Rating) -> (Memory, i64) {
    let m = next(prev, elapsed_secs.max(0) as f64 / DAY, g);
    (m, interval_secs(m, g))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_card_uses_initial_stability() {
        let (m, secs) = schedule(None, 0, 3);
        assert!((m.stability - 3.173).abs() < 1e-9);
        assert_eq!(secs, 3 * 86_400, "알맞음 → 3일 뒤");
        assert_eq!(schedule(None, 0, 1).1, RELEARN_SECS);
        assert!(schedule(None, 0, 4).1 > schedule(None, 0, 3).1);
        // 쉬울수록 난이도가 낮다
        assert!(schedule(None, 0, 4).0.difficulty < schedule(None, 0, 1).0.difficulty);
    }

    #[test]
    fn interval_matches_stability_at_90_percent() {
        assert!((retrievability(10.0, 10.0) - 0.9).abs() < 1e-9);
        let m = Memory { stability: 10.0, difficulty: 5.0 };
        assert_eq!(interval_secs(m, 3), 10 * 86_400);
    }

    #[test]
    fn recall_grows_and_lapse_shrinks() {
        let m = Memory { stability: 5.0, difficulty: 5.0 };
        let good = next(Some(m), 5.0, 3);
        let hard = next(Some(m), 5.0, 2);
        let easy = next(Some(m), 5.0, 4);
        let again = next(Some(m), 5.0, 1);
        assert!(hard.stability < good.stability && good.stability < easy.stability);
        assert!(good.stability > m.stability);
        assert!(again.stability < m.stability);
        assert!(again.difficulty > m.difficulty);
        assert!((1.0..=10.0).contains(&again.difficulty));
    }

    #[test]
    fn same_day_review_changes_little() {
        let m = Memory { stability: 3.0, difficulty: 5.0 };
        let s = next(Some(m), 0.01, 3).stability;
        assert!(s > 3.0 && s < 6.0, "{s}");
    }
}
