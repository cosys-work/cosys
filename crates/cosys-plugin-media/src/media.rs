//! The containers, read by hand: MP3, MP4 (and M4A), Ogg and WebM. Each reader walks only the
//! structure it needs, bounds every offset against the file, and answers `None` for anything it
//! cannot read whole, which the app shows as the file's closed state.
//!
//! What comes out is the `render` vocabulary's (`packages/plugins/src/render.ts`): for a sound its
//! length, codec, channels and sample rate; for a video its length, codec, size and whether it
//! carries sound. Never a title, a tag or any text from inside the file.

use serde_json::{json, Value};

/// What the app sends with the file.
pub const FORMATS: [&str; 5] = ["audio/mpeg", "audio/mp4", "audio/ogg", "video/mp4", "video/webm"];

/// A sound's description.
#[derive(Debug, PartialEq)]
pub struct Sound {
    pub duration_ms: u64,
    pub codec: &'static str,
    pub channels: u32,
    pub sample_rate: u32,
}

/// A video's description.
#[derive(Debug, PartialEq)]
pub struct Video {
    pub duration_ms: u64,
    pub codec: &'static str,
    pub width: u32,
    pub height: u32,
    pub sound: bool,
}

#[derive(Debug, PartialEq)]
pub enum Media {
    Sound(Sound),
    Video(Video),
}

/// The longest recording described: a day, as the vocabulary bounds it.
const DURATION_MAX_MS: u64 = 24 * 3_600_000;

/// The file, whatever its container, as the vocabulary's JSON; `None` when it cannot be read.
pub fn render(bytes: &[u8]) -> Option<Value> {
    let media = read(bytes)?;
    Some(match media {
        Media::Sound(s) => json!({
            "kind": "sound",
            "duration_ms": s.duration_ms,
            "codec": s.codec,
            "channels": s.channels,
            "sample_rate": s.sample_rate,
        }),
        Media::Video(v) => json!({
            "kind": "video",
            "duration_ms": v.duration_ms,
            "codec": v.codec,
            "width": v.width,
            "height": v.height,
            "sound": v.sound,
        }),
    })
}

/// The container, decided by its first bytes, read whole.
pub fn read(bytes: &[u8]) -> Option<Media> {
    let media = if bytes.get(4..8) == Some(b"ftyp") {
        mp4(bytes)
    } else if bytes.starts_with(b"OggS") {
        ogg(bytes).map(Media::Sound)
    } else if bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        webm(bytes)
    } else {
        mp3(bytes).map(Media::Sound)
    }?;
    let duration = match &media {
        Media::Sound(s) => s.duration_ms,
        Media::Video(v) => v.duration_ms,
    };
    (1..=DURATION_MAX_MS).contains(&duration).then_some(media)
}

fn be16(b: &[u8], at: usize) -> Option<u32> {
    Some(u16::from_be_bytes(b.get(at..at + 2)?.try_into().ok()?) as u32)
}
fn be32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?))
}
fn be64(b: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_be_bytes(b.get(at..at + 8)?.try_into().ok()?))
}
fn le16(b: &[u8], at: usize) -> Option<u32> {
    Some(u16::from_le_bytes(b.get(at..at + 2)?.try_into().ok()?) as u32)
}
fn le32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?))
}
fn le64(b: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_le_bytes(b.get(at..at + 8)?.try_into().ok()?))
}

fn millis(units: u64, per_second: u64) -> Option<u64> {
    if per_second == 0 {
        return None;
    }
    units.checked_mul(1000).map(|scaled| scaled / per_second)
}

// ── MP4 and M4A (ISO base media) ────────────────────────────────────────────────────────────

/// The boxes directly inside `body`, as `(type, content)`; `None` when one runs past the end.
fn boxes(body: &[u8]) -> Option<Vec<([u8; 4], &[u8])>> {
    let mut out = Vec::new();
    let mut at = 0usize;
    while at < body.len() {
        let size = be32(body, at)? as u64;
        let kind: [u8; 4] = body.get(at + 4..at + 8)?.try_into().ok()?;
        let (header, size) = match size {
            0 => (8u64, (body.len() - at) as u64),
            1 => (16u64, be64(body, at + 8)?),
            n => (8u64, n),
        };
        if size < header || at as u64 + size > body.len() as u64 {
            return None;
        }
        out.push((kind, &body[at + header as usize..at + size as usize]));
        at += size as usize;
        if out.len() > 4096 {
            return None;
        }
    }
    Some(out)
}

fn child<'a>(body: &'a [u8], kind: &[u8; 4]) -> Option<&'a [u8]> {
    boxes(body)?.into_iter().find(|(k, _)| k == kind).map(|(_, content)| content)
}

struct Track {
    handler: [u8; 4],
    codec: [u8; 4],
    entry: Vec<u8>,
}

fn track(trak: &[u8]) -> Option<Track> {
    let mdia = child(trak, b"mdia")?;
    let hdlr = child(mdia, b"hdlr")?;
    let handler: [u8; 4] = hdlr.get(8..12)?.try_into().ok()?;
    let stsd = child(child(child(mdia, b"minf")?, b"stbl")?, b"stsd")?;
    // version and flags, the entry count, then the first sample entry as a box.
    if be32(stsd, 4)? == 0 {
        return None;
    }
    let (codec, entry) = boxes(stsd.get(8..)?)?.into_iter().next()?;
    Some(Track { handler, codec, entry: entry.to_vec() })
}

fn mp4(bytes: &[u8]) -> Option<Media> {
    let top = boxes(bytes)?;
    let moov = top.iter().find(|(k, _)| k == b"moov")?.1;
    let mvhd = child(moov, b"mvhd")?;
    let (timescale, duration) = match mvhd.first()? {
        0 => (be32(mvhd, 12)? as u64, be32(mvhd, 16)? as u64),
        1 => (be32(mvhd, 20)? as u64, be64(mvhd, 24)?),
        _ => return None,
    };
    let duration_ms = millis(duration, timescale)?;
    let tracks: Vec<Track> = boxes(moov)?
        .into_iter()
        .filter(|(k, _)| k == b"trak")
        .filter_map(|(_, content)| track(content))
        .collect();
    let sound = tracks.iter().find(|t| &t.handler == b"soun");
    if let Some(video) = tracks.iter().find(|t| &t.handler == b"vide") {
        let codec = match &video.codec {
            b"avc1" | b"avc3" => "h264",
            b"hvc1" | b"hev1" => "h265",
            b"vp08" => "vp8",
            b"vp09" => "vp9",
            b"av01" => "av1",
            _ => return None,
        };
        // A visual sample entry: six reserved bytes and a reference index, sixteen more, then the
        // width and the height.
        let (width, height) = (be16(&video.entry, 24)?, be16(&video.entry, 26)?);
        if sound.is_some_and(|s| sound_codec(s).is_none()) {
            return None;
        }
        return Some(Media::Video(Video { duration_ms, codec, width, height, sound: sound.is_some() }));
    }
    let sound = sound?;
    // An audio sample entry: eight bytes as above, eight reserved, then channels, sample size, two
    // more reserved, and the rate as 16.16.
    Some(Media::Sound(Sound {
        duration_ms,
        codec: sound_codec(sound)?,
        channels: be16(&sound.entry, 16)?,
        sample_rate: be32(&sound.entry, 24)? >> 16,
    }))
}

fn sound_codec(track: &Track) -> Option<&'static str> {
    match &track.codec {
        b"mp4a" => Some("aac"),
        b"Opus" => Some("opus"),
        _ => None,
    }
}

// ── MP3 ─────────────────────────────────────────────────────────────────────────────────────

struct Frame {
    length: usize,
    samples: u32,
    sample_rate: u32,
    channels: u32,
    bitrate: u32,
    mpeg1: bool,
}

fn frame(b: &[u8], at: usize) -> Option<Frame> {
    let header = be32(b, at)?;
    if header >> 21 != 0x7ff {
        return None;
    }
    let version = (header >> 19) & 3; // 0: 2.5, 2: 2, 3: 1
    let layer = (header >> 17) & 3; // 1: layer III
    let bitrate_index = ((header >> 12) & 15) as usize;
    let rate_index = ((header >> 10) & 3) as usize;
    let padding = (header >> 9) & 1;
    let mode = (header >> 6) & 3;
    if version == 1 || layer != 1 || bitrate_index == 0 || bitrate_index == 15 || rate_index == 3 {
        return None;
    }
    let mpeg1 = version == 3;
    const V1: [u32; 15] = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
    const V2: [u32; 15] = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
    let bitrate = if mpeg1 { V1[bitrate_index] } else { V2[bitrate_index] } * 1000;
    let base = [44_100, 48_000, 32_000][rate_index];
    let sample_rate = match version {
        3 => base,
        2 => base / 2,
        _ => base / 4,
    };
    let samples = if mpeg1 { 1152 } else { 576 };
    let length = (samples / 8 * bitrate / sample_rate + padding) as usize;
    if length < 4 {
        return None;
    }
    Some(Frame { length, samples, sample_rate, channels: if mode == 3 { 1 } else { 2 }, bitrate, mpeg1 })
}

fn mp3(b: &[u8]) -> Option<Sound> {
    // An ID3v2 tag first, its size four seven-bit bytes, and ten more when it has a footer.
    let mut start = 0usize;
    if b.starts_with(b"ID3") {
        let size = b.get(6..10)?.iter().try_fold(0usize, |size, &byte| {
            (byte < 0x80).then_some((size << 7) | byte as usize)
        })?;
        start = 10 + size + if b.get(5)? & 0x10 != 0 { 10 } else { 0 };
    }
    let first = frame(b, start)?;
    // Three frames in a row, each where the one before says it ends: a stream, not a stray sync.
    let mut at = start;
    for _ in 0..3 {
        let next = frame(b, at)?;
        if next.sample_rate != first.sample_rate {
            return None;
        }
        at += next.length;
    }
    // A Xing or Info header in the first frame counts the frames of a variable-rate stream.
    let side = match (first.mpeg1, first.channels) {
        (true, 2) => 32,
        (true, _) => 17,
        (false, 2) => 17,
        (false, _) => 9,
    };
    let tag = start + 4 + side;
    let frames = match b.get(tag..tag + 4) {
        Some(b"Xing") | Some(b"Info") if be32(b, tag + 4)? & 1 == 1 => Some(be32(b, tag + 8)? as u64),
        _ if b.get(start + 36..start + 40) == Some(b"VBRI") => Some(be32(b, start + 50)? as u64),
        _ => None,
    };
    let duration_ms = match frames {
        Some(frames) => millis(frames * first.samples as u64, first.sample_rate as u64)?,
        None => millis(((b.len() - start) as u64) * 8, first.bitrate as u64)?,
    };
    Some(Sound { duration_ms, codec: "mp3", channels: first.channels, sample_rate: first.sample_rate })
}

// ── Ogg: Opus and Vorbis ────────────────────────────────────────────────────────────────────

/// One page's header: its granule position, and where its body starts and ends.
fn ogg_page(b: &[u8], at: usize) -> Option<(u64, usize, usize)> {
    if b.get(at..at + 4)? != b"OggS" || *b.get(at + 4)? != 0 {
        return None;
    }
    let granule = le64(b, at + 6)?;
    let segments = *b.get(at + 26)? as usize;
    let table = b.get(at + 27..at + 27 + segments)?;
    let body = at + 27 + segments;
    let end = body + table.iter().map(|&n| n as usize).sum::<usize>();
    (end <= b.len()).then_some((granule, body, end))
}

fn ogg(b: &[u8]) -> Option<Sound> {
    let (_, body, _) = ogg_page(b, 0)?;
    let id = b.get(body..)?;
    let (codec, channels, sample_rate, granule_rate, pre_skip) = if id.starts_with(b"OpusHead") {
        (
            "opus",
            *id.get(9)? as u32,
            le32(id, 12)?,
            48_000u64,
            le16(id, 10)? as u64,
        )
    } else if id.starts_with(b"\x01vorbis") {
        let rate = le32(id, 12)?;
        ("vorbis", *id.get(11)? as u32, rate, rate as u64, 0)
    } else {
        return None;
    };
    // Walk every page: a stream that does not hold together page by page is not read.
    let mut at = 0usize;
    let mut last = 0u64;
    let mut pages = 0u32;
    while at < b.len() {
        let (granule, _, end) = ogg_page(b, at)?;
        if granule != u64::MAX {
            last = granule;
        }
        at = end;
        pages += 1;
        if pages > 1_000_000 {
            return None;
        }
    }
    let sample_rate = if sample_rate == 0 { granule_rate as u32 } else { sample_rate };
    Some(Sound {
        duration_ms: millis(last.checked_sub(pre_skip)?, granule_rate)?,
        codec,
        channels,
        sample_rate,
    })
}

// ── WebM (Matroska) ─────────────────────────────────────────────────────────────────────────

/// An EBML variable-length integer at `at`: its value (marker kept for an id), and its length.
fn vint(b: &[u8], at: usize, keep_marker: bool) -> Option<(u64, usize)> {
    let first = *b.get(at)?;
    let length = first.leading_zeros() as usize + 1;
    if length > 8 {
        return None;
    }
    let mut value = if keep_marker { first as u64 } else { (first & (0xff >> length)) as u64 };
    for byte in b.get(at + 1..at + length)? {
        value = (value << 8) | *byte as u64;
    }
    Some((value, length))
}

/// The elements directly inside `body`, as `(id, content)`. An element of unknown size runs to
/// the end of its parent, as a live recording's segment does.
fn elements(body: &[u8]) -> Option<Vec<(u64, &[u8])>> {
    let mut out = Vec::new();
    let mut at = 0usize;
    while at < body.len() {
        let (id, id_len) = vint(body, at, true)?;
        let (size, size_len) = vint(body, at + id_len, false)?;
        let start = at + id_len + size_len;
        let unknown = size == (1u64 << (7 * size_len)) - 1;
        let end = if unknown { body.len() } else { start.checked_add(size as usize)? };
        if end > body.len() {
            return None;
        }
        out.push((id, &body[start..end]));
        at = end;
        if out.len() > 100_000 {
            return None;
        }
    }
    Some(out)
}

fn uint(content: &[u8]) -> Option<u64> {
    (content.len() <= 8).then(|| content.iter().fold(0u64, |v, &byte| (v << 8) | byte as u64))
}

fn float(content: &[u8]) -> Option<f64> {
    match content.len() {
        4 => Some(f32::from_be_bytes(content.try_into().ok()?) as f64),
        8 => Some(f64::from_be_bytes(content.try_into().ok()?)),
        _ => None,
    }
}

fn webm(b: &[u8]) -> Option<Media> {
    let top = elements(b)?;
    let header = top.iter().find(|(id, _)| *id == 0x1a45dfa3)?.1;
    let doctype = elements(header)?.into_iter().find(|(id, _)| *id == 0x4282)?.1;
    if doctype != b"webm" {
        return None;
    }
    let segment = elements(top.iter().find(|(id, _)| *id == 0x18538067)?.1)?;
    let info = elements(segment.iter().find(|(id, _)| *id == 0x1549a966)?.1)?;
    let scale = info.iter().find(|(id, _)| *id == 0x2ad7b1).map_or(Some(1_000_000), |(_, c)| uint(c))?;
    let duration = float(info.iter().find(|(id, _)| *id == 0x4489)?.1)?;
    if !duration.is_finite() || duration <= 0.0 {
        return None;
    }
    let duration_ms = (duration * scale as f64 / 1_000_000.0) as u64;

    let tracks = elements(segment.iter().find(|(id, _)| *id == 0x1654ae6b)?.1)?;
    let mut video: Option<(&'static str, u32, u32)> = None;
    let mut sound: Option<(&'static str, u32, u32)> = None;
    for (_, entry) in tracks.iter().filter(|(id, _)| *id == 0xae) {
        let fields = elements(entry)?;
        let get = |want: u64| fields.iter().find(|(id, _)| *id == want).map(|(_, c)| *c);
        let codec = get(0x86)?;
        match uint(get(0x83)?)? {
            1 => {
                let shape = elements(get(0xe0)?)?;
                let size = |want: u64| shape.iter().find(|(id, _)| *id == want).and_then(|(_, c)| uint(c));
                let codec = match codec {
                    b"V_VP8" => "vp8",
                    b"V_VP9" => "vp9",
                    b"V_AV1" => "av1",
                    _ => return None,
                };
                video = Some((codec, size(0xb0)? as u32, size(0xba)? as u32));
            }
            2 => {
                let codec = match codec {
                    b"A_OPUS" => "opus",
                    b"A_VORBIS" => "vorbis",
                    _ => return None,
                };
                let audio = match get(0xe1) {
                    Some(content) => elements(content)?,
                    None => Vec::new(),
                };
                let channels = audio.iter().find(|(id, _)| *id == 0x9f).map_or(Some(1), |(_, c)| uint(c))?;
                let rate = audio.iter().find(|(id, _)| *id == 0xb5).map_or(Some(8_000.0), |(_, c)| float(c))?;
                sound = Some((codec, channels as u32, rate as u32));
            }
            _ => {}
        }
    }
    match (video, sound) {
        (Some((codec, width, height)), sound) => {
            Some(Media::Video(Video { duration_ms, codec, width, height, sound: sound.is_some() }))
        }
        (None, Some((codec, channels, sample_rate))) => {
            Some(Media::Sound(Sound { duration_ms, codec, channels, sample_rate }))
        }
        (None, None) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bx(kind: &[u8; 4], content: &[u8]) -> Vec<u8> {
        let mut out = ((content.len() + 8) as u32).to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(content);
        out
    }

    fn trak(handler: &[u8; 4], codec: &[u8; 4], entry: &[u8]) -> Vec<u8> {
        let mut hdlr = vec![0u8; 8];
        hdlr.extend_from_slice(handler);
        hdlr.extend_from_slice(&[0u8; 12]);
        let mut stsd = vec![0, 0, 0, 0, 0, 0, 0, 1];
        stsd.extend(bx(codec, entry));
        let stbl = bx(b"stbl", &bx(b"stsd", &stsd));
        let minf = bx(b"minf", &stbl);
        let mdia = bx(b"mdia", &[bx(b"hdlr", &hdlr), minf].concat());
        bx(b"trak", &mdia)
    }

    fn mvhd(timescale: u32, duration: u32) -> Vec<u8> {
        let mut content = vec![0u8; 12];
        content.extend(timescale.to_be_bytes());
        content.extend(duration.to_be_bytes());
        content.extend([0u8; 80]);
        bx(b"mvhd", &content)
    }

    fn sound_entry(channels: u16, rate: u32) -> Vec<u8> {
        let mut entry = vec![0u8; 16];
        entry.extend(channels.to_be_bytes());
        entry.extend([0, 16, 0, 0, 0, 0]);
        entry.extend((rate << 16).to_be_bytes());
        entry
    }

    fn video_entry(width: u16, height: u16) -> Vec<u8> {
        let mut entry = vec![0u8; 24];
        entry.extend(width.to_be_bytes());
        entry.extend(height.to_be_bytes());
        entry.extend([0u8; 50]);
        entry
    }

    fn mp4_file(tracks: &[Vec<u8>]) -> Vec<u8> {
        let mut moov = mvhd(1000, 61_500);
        for t in tracks {
            moov.extend(t);
        }
        [bx(b"ftyp", b"isom\0\0\0\0"), bx(b"moov", &moov), bx(b"mdat", &[0u8; 64])].concat()
    }

    #[test]
    fn reads_an_mp4_video_and_an_m4a_sound() {
        let film = mp4_file(&[
            trak(b"vide", b"avc1", &video_entry(1280, 720)),
            trak(b"soun", b"mp4a", &sound_entry(2, 44_100)),
        ]);
        assert_eq!(
            read(&film),
            Some(Media::Video(Video { duration_ms: 61_500, codec: "h264", width: 1280, height: 720, sound: true }))
        );
        let note = mp4_file(&[trak(b"soun", b"mp4a", &sound_entry(1, 48_000))]);
        assert_eq!(
            read(&note),
            Some(Media::Sound(Sound { duration_ms: 61_500, codec: "aac", channels: 1, sample_rate: 48_000 }))
        );
    }

    #[test]
    fn refuses_an_mp4_that_runs_past_its_end_or_carries_an_unknown_codec() {
        let mut cut = mp4_file(&[trak(b"soun", b"mp4a", &sound_entry(1, 48_000))]);
        cut.truncate(cut.len() - 10);
        assert_eq!(read(&cut), None);
        let odd = mp4_file(&[trak(b"vide", b"mjpg", &video_entry(640, 480))]);
        assert_eq!(read(&odd), None);
        assert_eq!(read(b"\0\0\0\x08ftyp"), None);
    }

    fn mp3_frames(count: usize) -> Vec<u8> {
        // MPEG-1 layer III, 128 kb/s, 44.1 kHz, joint stereo, no padding: 417 bytes a frame.
        let mut out = Vec::new();
        for _ in 0..count {
            let mut f = vec![0xff, 0xfb, 0x90, 0x44];
            f.resize(417, 0);
            out.extend(f);
        }
        out
    }

    #[test]
    fn reads_an_mp3_by_its_frames_and_its_xing_count() {
        let mut tagged = b"ID3\x04\0\0\0\0\0\x0a".to_vec();
        tagged.extend([0u8; 10]);
        tagged.extend(mp3_frames(100));
        let sound = mp3(&tagged).unwrap();
        assert_eq!(sound.channels, 2);
        assert_eq!(sound.sample_rate, 44_100);
        // 100 frames of 417 bytes at 128 kb/s.
        assert_eq!(sound.duration_ms, 41_700 * 8 / 128);

        let mut vbr = mp3_frames(5);
        vbr[4 + 32..4 + 36].copy_from_slice(b"Xing");
        vbr[4 + 36..4 + 40].copy_from_slice(&1u32.to_be_bytes());
        vbr[4 + 40..4 + 44].copy_from_slice(&1000u32.to_be_bytes());
        assert_eq!(mp3(&vbr).unwrap().duration_ms, 1000 * 1152 * 1000 / 44_100);
    }

    #[test]
    fn refuses_bytes_that_are_not_three_frames_in_a_row() {
        let mut broken = mp3_frames(3);
        broken[417] = 0;
        assert_eq!(read(&broken), None);
        assert_eq!(read(b"hello, this is text"), None);
    }

    fn ogg_page(granule: u64, body: &[u8]) -> Vec<u8> {
        let mut page = b"OggS\0\0".to_vec();
        page.extend(granule.to_le_bytes());
        page.extend([0u8; 12]);
        page.push(1);
        page.push(body.len() as u8);
        page.extend(body);
        page
    }

    #[test]
    fn reads_an_ogg_opus_stream_to_its_last_granule() {
        let mut opus = b"OpusHead\x01\x02".to_vec();
        opus.extend(312u16.to_le_bytes());
        opus.extend(44_100u32.to_le_bytes());
        opus.extend([0, 0, 0]);
        let file = [ogg_page(0, &opus), ogg_page(0, b"OpusTags"), ogg_page(48_000 * 3 + 312, &[0u8; 20])].concat();
        assert_eq!(
            read(&file),
            Some(Media::Sound(Sound { duration_ms: 3000, codec: "opus", channels: 2, sample_rate: 44_100 }))
        );
        let mut cut = file.clone();
        cut.truncate(file.len() - 5);
        assert_eq!(read(&cut), None);
    }

    fn el(id: &[u8], content: &[u8]) -> Vec<u8> {
        let mut out = id.to_vec();
        out.push(0x80 | content.len() as u8);
        out.extend(content);
        out
    }

    fn webm_file(codec: &[u8], with_sound: bool) -> Vec<u8> {
        let header = el(&[0x1a, 0x45, 0xdf, 0xa3], &el(&[0x42, 0x82], b"webm"));
        let info = el(&[0x15, 0x49, 0xa9, 0x66], &[el(&[0x2a, 0xd7, 0xb1], &[0x0f, 0x42, 0x40]), el(&[0x44, 0x89], &2500.0f32.to_be_bytes())].concat());
        let shape = el(&[0xe0], &[el(&[0xb0], &[0x02, 0x80]), el(&[0xba], &[0x01, 0xe0])].concat());
        let mut tracks = el(&[0xae], &[el(&[0x83], &[1]), el(&[0x86], codec), shape].concat());
        if with_sound {
            tracks.extend(el(&[0xae], &[el(&[0x83], &[2]), el(&[0x86], b"A_OPUS")].concat()));
        }
        let segment = el(&[0x18, 0x53, 0x80, 0x67], &[info, el(&[0x16, 0x54, 0xae, 0x6b], &tracks)].concat());
        [header, segment].concat()
    }

    #[test]
    fn reads_a_webm_video_with_its_size_and_sound() {
        assert_eq!(
            read(&webm_file(b"V_VP9", true)),
            Some(Media::Video(Video { duration_ms: 2500, codec: "vp9", width: 640, height: 480, sound: true }))
        );
        assert_eq!(read(&webm_file(b"V_THEORA", false)), None);
    }

    #[test]
    fn renders_the_vocabulary_and_nothing_else() {
        let note = mp4_file(&[trak(b"soun", b"mp4a", &sound_entry(1, 48_000))]);
        let value = render(&note).unwrap();
        let keys: Vec<&String> = value.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["channels", "codec", "duration_ms", "kind", "sample_rate"]);
        assert_eq!(render(&[]), None);
    }
}
