---
name: cosys-plugin-media
description: Check and describe a sound or video file with cosys-plugin-media, as a Rust library or as the media plugin of @cosys/plugins. Use when an app must refuse a malformed MP3, MP4, Ogg or WebM file, or needs its length, codec or size before playing it.
---

# cosys-plugin-media

It reads the container and decodes nothing. Your own player plays the file.

```rust
use cosys_plugin_media::media::{read, render, Media, FORMATS};

fn main() {
    assert!(FORMATS.contains(&"video/webm"));
    assert!(render(b"not a recording").is_none());
    match read(b"not a recording") {
        Some(Media::Sound(s)) => println!("{} ms of {}", s.duration_ms, s.codec),
        Some(Media::Video(v)) => println!("{} by {}", v.width, v.height),
        None => println!("refused"),
    }
}
```

`render` gives the same facts as JSON.

## In a TypeScript app

`@cosys/plugins` ships this module built and pinned as `MEDIA` in `@cosys/plugins/core`. Load it with
`loadPlugin`, and check its output with `@cosys/plugins/render`. You need the crate only to use it from
Rust or to change it.

## Rules

- Show a refused file as closed. Do not hand it to a player.
- A rebuilt module has a new SHA-256, so its manifest needs the new one.

More: [cosys-plugin-media on crates.io](https://crates.io/crates/cosys-plugin-media).
