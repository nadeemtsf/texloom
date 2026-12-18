//! Only an estimate for the interactive preview. Native compilation decides
//! the actual size. Read dimensions and density, never decode pixel data.
pub fn natural_size(data: &[u8]) -> Option<[f64; 2]> {
    let word = |n: usize| Some(u16::from_be_bytes(data.get(n..n + 2)?.try_into().ok()?));
    let long = |n: usize| Some(u32::from_be_bytes(data.get(n..n + 4)?.try_into().ok()?));
    let mut dpi = [72.0, 72.0];
    let mut size = None;
    if data.starts_with(b"\x89PNG\r\n\x1a\n")
        && data.get(12..16) == Some(b"IHDR")
        && long(8) == Some(13)
    {
        size = Some([long(16)?, long(20)?]);
        let mut at = 8;
        while at + 12 <= data.len() {
            let len = long(at)? as usize;
            match data.get(at + 4..at + 8)? {
                b"pHYs" if len == 9 && data.get(at + 16) == Some(&1) => {
                    dpi = [
                        long(at + 8)? as f64 * 0.0254,
                        long(at + 12)? as f64 * 0.0254,
                    ];
                    break;
                }
                b"IDAT" | b"IEND" => break,
                _ => at = at.checked_add(len)?.checked_add(12)?,
            }
        }
    } else if data.starts_with(&[0xff, 0xd8]) {
        let mut at = 2;
        while data.get(at) == Some(&0xff) {
            at += 1;
            while data.get(at) == Some(&0xff) {
                at += 1;
            }
            let marker = *data.get(at)?;
            at += 1;
            if matches!(marker, 0xda | 0xd9) {
                break;
            }
            let len = word(at)? as usize;
            if len < 2 {
                return None;
            }
            match marker {
                0xe0 if len >= 16 && data.get(at + 2..at + 7) == Some(b"JFIF\0") => {
                    let unit = match data.get(at + 9)? {
                        1 => 1.,
                        2 => 2.54,
                        _ => 0.,
                    };
                    if unit > 0. {
                        dpi = [word(at + 10)? as f64 * unit, word(at + 12)? as f64 * unit];
                    }
                }
                0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf if len >= 8 => {
                    size = Some([word(at + 5)? as u32, word(at + 3)? as u32]);
                    break;
                }
                _ => (),
            }
            at += len;
        }
    }
    let [w, h] = size?;
    if w == 0 || h == 0 || u64::from(w) * u64::from(h) > 32_000_000 || dpi.iter().any(|d| *d <= 0.)
    {
        return None;
    }
    Some([w as f64 * 72. / dpi[0], h as f64 * 72. / dpi[1]])
}
