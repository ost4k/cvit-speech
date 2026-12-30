//! Browser ABI. Use the pinned TinyASR ABI that existing JS consumers already speak.

#![cfg(target_arch = "wasm32")]

#[path = "../../../vendor/tinyasr/web/wasm/src/lib.rs"]
#[rustfmt::skip]
mod upstream;
pub use upstream::*;

use cvit_speech_core::window::{Cursor, OVERLAP_SECONDS, WINDOW_SECONDS};

/// # Safety
/// The worker supplies a valid buffer of n aligned PCM samples.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cvit_language_span(pcm: *const f32, n: usize) -> usize {
    cvit_speech_core::language_span(unsafe { std::slice::from_raw_parts(pcm, n) })
}

pub struct Book {
    cursor: Cursor,
    pcm: Box<[f32]>,
}

#[unsafe(no_mangle)]
pub extern "C" fn cvit_book_window_seconds() -> u32 {
    WINDOW_SECONDS
}

#[unsafe(no_mangle)]
pub extern "C" fn cvit_book_overlap_seconds() -> u32 {
    OVERLAP_SECONDS
}

#[unsafe(no_mangle)]
pub extern "C" fn cvit_book_new() -> *mut Book {
    let cursor = Cursor::new(WINDOW_SECONDS, OVERLAP_SECONDS).expect("fixed book window");
    let pcm = vec![0.0; cursor.size()].into_boxed_slice();
    Box::into_raw(Box::new(Book { cursor, pcm }))
}

// The local browser adapter owns this handle and never shares it with another worker.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cvit_book_free(book: *mut Book) {
    drop(unsafe { Box::from_raw(book) });
}

#[unsafe(no_mangle)]
pub extern "C" fn cvit_book_pcm(book: &mut Book) -> *mut f32 {
    book.pcm.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn cvit_book_filled(book: &Book) -> usize {
    book.cursor.filled()
}

#[unsafe(no_mangle)]
pub extern "C" fn cvit_book_wrote(book: &mut Book, count: usize) -> u32 {
    u32::from(book.cursor.wrote(count))
}

#[unsafe(no_mangle)]
pub extern "C" fn cvit_book_advance(book: &mut Book) -> u32 {
    if !book.cursor.advance() {
        return 0;
    }
    book.pcm
        .copy_within(book.cursor.size() - book.cursor.overlap().., 0);
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn cvit_book_start(book: &Book) -> f64 {
    book.cursor.ownership(false).start
}

#[unsafe(no_mangle)]
pub extern "C" fn cvit_book_upper(book: &Book, last: u32) -> f64 {
    book.cursor.ownership(last != 0).upper
}

#[unsafe(no_mangle)]
pub extern "C" fn cvit_book_owns_word(book: &Book, last: u32, relative_start: f64) -> u32 {
    u32::from(book.cursor.ownership(last != 0).owns(relative_start))
}
