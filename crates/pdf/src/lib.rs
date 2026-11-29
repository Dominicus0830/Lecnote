// pdfium으로 PDF 쪽을 흑백 이미지와 텍스트로 뽑는다 (슬라이드 매칭, 첨부 검색용)

use pdfium_render::prelude::*;
use std::path::Path;
use std::sync::OnceLock;

/// pdfium 바인딩은 프로세스당 한 번만 만들 수 있어서 전역으로 둔다.
static PDFIUM: OnceLock<Pdfium> = OnceLock::new();

/// `dll_dir`의 pdfium.dll을 로드. 두 번째 호출부터는 아무것도 안 한다.
pub fn init(dll_dir: &Path) -> Result<(), PdfiumError> {
    if PDFIUM.get().is_none() {
        let b = Pdfium::bind_to_library(Pdfium::pdfium_platform_library_name_at_path(dll_dir))?;
        let _ = PDFIUM.set(Pdfium::new(b));
    }
    Ok(())
}

pub struct Page {
    pub text: String,
    pub w: usize,
    pub h: usize,
    /// 밝기 0~255, 행 우선 w*h
    pub gray: Vec<u8>,
}

/// 모든 쪽을 가로 `width`px 흑백으로 렌더링하고 텍스트도 같이 뽑는다.
pub fn load(path: &Path, width: i32) -> Result<Vec<Page>, PdfiumError> {
    let pdfium = PDFIUM.get().expect("lecnote_pdf::init을 먼저 호출");
    let doc = pdfium.load_pdf_from_file(path, None)?;
    let cfg = PdfRenderConfig::new().set_target_width(width);
    let mut out = Vec::new();
    for page in doc.pages().iter() {
        let text = page.text()?.all();
        let bmp = page.render_with_config(&cfg)?;
        let (w, h) = (bmp.width() as usize, bmp.height() as usize);
        out.push(Page { text, w, h, gray: luma(&bmp.as_rgba_bytes()) });
    }
    Ok(out)
}

/// 한 쪽(0부터)을 가로 `width`px 컬러로 그린다 → (RGBA, 가로, 세로, 전체 쪽 수). 스캔·필기 PDF를 Claude에게 이미지로 보여 줄 때
pub fn render_page(path: &Path, index: usize, width: i32) -> Result<(Vec<u8>, usize, usize, usize), PdfiumError> {
    let pdfium = PDFIUM.get().expect("lecnote_pdf::init을 먼저 호출");
    let doc = pdfium.load_pdf_from_file(path, None)?;
    let n = doc.pages().len() as usize;
    let page = doc.pages().get(index.min(n.saturating_sub(1)) as PdfPageIndex)?;
    let bmp = page.render_with_config(&PdfRenderConfig::new().set_target_width(width))?;
    Ok((bmp.as_rgba_bytes().to_vec(), bmp.width() as usize, bmp.height() as usize, n))
}

/// 쪽 수와 첫 쪽 크기(pt). 렌더링 없이 열기만 → 수백 쪽 교재도 빠르다 (첨부 자동 분류용).
pub fn info(path: &Path) -> Result<(usize, f32, f32), PdfiumError> {
    let pdfium = PDFIUM.get().expect("lecnote_pdf::init을 먼저 호출");
    let doc = pdfium.load_pdf_from_file(path, None)?;
    let n = doc.pages().len() as usize;
    let first = doc.pages().get(0)?;
    Ok((n, first.width().value, first.height().value))
}

/// RGBA → 밝기 (BT.601 정수 근사)
fn luma(rgba: &[u8]) -> Vec<u8> {
    rgba.chunks_exact(4)
        .map(|p| ((p[0] as u32 * 77 + p[1] as u32 * 150 + p[2] as u32 * 29) >> 8) as u8)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn luma_weights() {
        assert_eq!(luma(&[255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255]), vec![255, 0, 76]);
    }
}
