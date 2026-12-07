pub struct PageDimensions {
    pub stride: f64,
    pub height: f64,
    pub padding_top: f64,
    pub padding_bottom: f64,
}

pub fn page_breaks(
    lines: &mut [f64],
    origin: f64,
    mut page: u32,
    dimensions: PageDimensions,
    check_top: bool,
) -> (u32, f64) {
    let PageDimensions {
        stride,
        height: page_height,
        padding_top,
        padding_bottom,
    } = dimensions;
    let mut shift = 0.0;
    for line in lines.as_chunks_mut::<2>().0 {
        let top = line[0];
        let bottom = line[1];
        let page_top = f64::from(page) * stride;
        let spill = origin + bottom + shift > page_top + page_height - padding_bottom + 0.5;
        let mut height = 0.0;
        if spill || check_top && origin + top + shift < page_top + padding_top - 0.5 {
            if spill {
                page += 1;
            }
            height = f64::from(page) * stride + padding_top - origin - top - shift;
            if height > 0.5 {
                shift += height;
            }
        }
        line[0] = height;
    }
    (page, shift)
}
