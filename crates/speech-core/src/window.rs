//! Overlap ownership based on the start of each word.

use crate::SAMPLE_RATE;

pub const WINDOW_SECONDS: u32 = 60;
pub const OVERLAP_SECONDS: u32 = 4;

/// The same PCM sample coordinates for a streamed file and the browser decoder.
pub struct Cursor {
    start: u64,
    filled: usize,
    size: usize,
    overlap: usize,
    index: usize,
}

impl Cursor {
    pub fn new(seconds: u32, overlap: u32) -> Option<Self> {
        (0 < overlap && overlap < seconds && seconds <= 120).then(|| Self {
            start: 0,
            filled: 0,
            size: (seconds * SAMPLE_RATE) as usize,
            overlap: (overlap * SAMPLE_RATE) as usize,
            index: 0,
        })
    }

    pub fn size(&self) -> usize {
        self.size
    }
    pub fn overlap(&self) -> usize {
        self.overlap
    }
    pub fn filled(&self) -> usize {
        self.filled
    }
    pub fn remaining(&self) -> usize {
        self.size - self.filled
    }
    pub fn index(&self) -> usize {
        self.index
    }

    pub fn wrote(&mut self, count: usize) -> bool {
        if count > self.remaining() {
            return false;
        }
        self.filled += count;
        true
    }

    pub fn advance(&mut self) -> bool {
        if self.remaining() != 0 {
            return false;
        }
        self.start += (self.size - self.overlap) as u64;
        self.filled = self.overlap;
        self.index += 1;
        true
    }

    pub fn ownership(&self, last: bool) -> Ownership {
        let rate = f64::from(SAMPLE_RATE);
        Ownership::for_window(
            self.start as f64 / rate,
            (self.start + self.filled as u64) as f64 / rate,
            self.overlap as f64 / rate,
            self.index == 0,
            last,
        )
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ownership {
    pub start: f64,
    pub lower: f64,
    pub upper: f64,
}

impl Ownership {
    pub fn for_window(start: f64, end: f64, overlap: f64, first: bool, last: bool) -> Self {
        let half_overlap = overlap / 2.0;
        Self {
            start,
            lower: if first { start } else { start + half_overlap },
            upper: if last { end } else { end - half_overlap },
        }
    }

    pub fn owns(self, relative_start: f64) -> bool {
        let absolute_start = self.start + relative_start;
        self.lower <= absolute_start && absolute_start < self.upper
    }
}

#[cfg(test)]
mod tests {
    use super::Ownership;

    #[test]
    fn a_word_on_the_overlap_boundary_belongs_to_the_following_part() {
        let first = Ownership::for_window(0.0, 60.0, 4.0, true, false);
        let final_part = Ownership::for_window(56.0, 63.0, 4.0, false, true);

        assert!(first.owns(57.99));
        assert!(!first.owns(58.0));
        assert!(!final_part.owns(1.99));
        assert!(final_part.owns(2.0));
        assert!(!final_part.owns(7.0));
    }
}
