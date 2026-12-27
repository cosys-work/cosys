//! **Media**, the renderer for sound and video in posts (ADR-21 §7, ADR-24 §7; PLAN M22-6).
//!
//! A post may carry an MP3, an M4A, an Ogg, an MP4 or a WebM (`@cosys/posts/formats`). This
//! module is handed the one the patient opened, reads its container, and says how long it is,
//! which codec it is in and, for a video, its size; the app plays the file with its own player
//! and its own controls (founder, 2026-10-25). A file it cannot read whole is refused, and the
//! app shows the file's closed state instead.
//!
//! **What it may reach is the file and nothing else**: `cosys.file`, `cosys.file_into` and
//! `cosys.render` are its only imports, and the host refuses a module that asks for more
//! (`packages/plugins/src/host.ts`). It reads no projection, has no clock and no network.
//!
//! The readers live in `media`, a plain module, so `cargo test` runs them on the laptop.

pub mod media;

#[cfg(target_arch = "wasm32")]
mod abi {
    #[link(wasm_import_module = "cosys")]
    extern "C" {
        /// The file's length in bytes, or -1 when none was handed over.
        #[link_name = "file"]
        fn host_file() -> i32;
        /// Copies the file into `into`, which holds that many bytes.
        #[link_name = "file_into"]
        fn host_file_into(into: *mut u8);
        /// The rendering, JSON.
        #[link_name = "render"]
        fn host_render(json: *const u8, len: usize);
    }

    /// Room for the event. Never freed: the host throws the whole instance away after one event.
    #[no_mangle]
    pub extern "C" fn cosys_alloc(len: usize) -> *mut u8 {
        let mut buf = Vec::<u8>::with_capacity(len);
        let ptr = buf.as_mut_ptr();
        core::mem::forget(buf);
        ptr
    }

    /// The event says only "render"; the file is what matters. 0 with a rendering, 1 without.
    #[no_mangle]
    pub unsafe extern "C" fn cosys_handle(_ptr: *const u8, _len: usize) -> i32 {
        let len = host_file();
        if len < 0 {
            return 1;
        }
        let mut file = vec![0u8; len as usize];
        host_file_into(file.as_mut_ptr());
        let Some(rendering) = crate::media::render(&file) else { return 1 };
        let json = rendering.to_string();
        host_render(json.as_ptr(), json.len());
        0
    }
}
