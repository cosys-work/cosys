//! A PDF's text, read by hand: the objects, the page tree, each page's content streams, and the
//! fonts' maps from codes to characters. Enough of the format for the reports, letters and
//! leaflets a family posts; not a renderer of pictures, which the app's own rasteriser draws.
//!
//! **Every read is bounded** by the file: an offset past the end, a stream that will not inflate,
//! a reference to nothing or a loop in the page tree ends that part of the read, and a file with
//! no page tree at all is refused. An encrypted file is refused whole, since its text would come
//! out as noise. A page with no text (a scan) comes back with empty text, and the app says so.

use std::collections::{BTreeMap, BTreeSet};

use miniz_oxide::inflate::decompress_to_vec_zlib_with_limit;
use serde_json::{json, Value};

/// Pages whose text is given, and the most text of one (`packages/plugins/src/render.ts`).
pub const PAGES_SHOWN: usize = 100;
pub const PAGE_TEXT_MAX: usize = 20_000;
/// The most one stream may inflate to.
const INFLATED_MAX: usize = 16 * 1024 * 1024;
const DEPTH_MAX: usize = 64;

type Dict = Vec<(Vec<u8>, Obj)>;

#[derive(Clone, Debug, PartialEq)]
pub enum Obj {
    Null,
    Bool(bool),
    Num(f64),
    Name(Vec<u8>),
    Str(Vec<u8>),
    Arr(Vec<Obj>),
    Dict(Dict),
    Ref(u32),
    Stream(Dict, Vec<u8>),
    /// A bare keyword: an operator in a content stream, or `obj`, `stream` and the like.
    Op(Vec<u8>),
}

fn get<'a>(dict: &'a Dict, key: &[u8]) -> Option<&'a Obj> {
    dict.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

fn dict_of(obj: &Obj) -> Option<&Dict> {
    match obj {
        Obj::Dict(d) | Obj::Stream(d, _) => Some(d),
        _ => None,
    }
}

fn is_ws(byte: u8) -> bool {
    matches!(byte, 0 | 9 | 10 | 12 | 13 | 32)
}

fn is_delim(byte: u8) -> bool {
    matches!(byte, b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%')
}

fn find(haystack: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    if from >= haystack.len() {
        return None;
    }
    haystack[from..].windows(needle.len()).position(|w| w == needle).map(|at| at + from)
}

struct Lexer<'a> {
    b: &'a [u8],
    at: usize,
}

impl<'a> Lexer<'a> {
    fn new(b: &'a [u8], at: usize) -> Self {
        Lexer { b, at }
    }

    fn peek(&self) -> Option<u8> {
        self.b.get(self.at).copied()
    }

    fn skip_ws(&mut self) {
        while let Some(byte) = self.peek() {
            if is_ws(byte) {
                self.at += 1;
            } else if byte == b'%' {
                while let Some(byte) = self.peek() {
                    if byte == b'\n' || byte == b'\r' {
                        break;
                    }
                    self.at += 1;
                }
            } else {
                break;
            }
        }
    }

    fn word(&mut self) -> &'a [u8] {
        let start = self.at;
        while let Some(byte) = self.peek() {
            if is_ws(byte) || is_delim(byte) {
                break;
            }
            self.at += 1;
        }
        &self.b[start..self.at]
    }

    /// One value, or `None` at the end or at something that is not one.
    fn parse(&mut self, depth: usize) -> Option<Obj> {
        if depth > DEPTH_MAX {
            return None;
        }
        self.skip_ws();
        let byte = self.peek()?;
        match byte {
            b'/' => {
                self.at += 1;
                Some(Obj::Name(unescape_name(self.word())))
            }
            b'(' => self.literal().map(Obj::Str),
            b'<' if self.b.get(self.at + 1) == Some(&b'<') => {
                self.at += 2;
                let mut dict = Dict::new();
                loop {
                    self.skip_ws();
                    if self.b.get(self.at..self.at + 2)? == b">>" {
                        self.at += 2;
                        return Some(Obj::Dict(dict));
                    }
                    let Obj::Name(key) = self.parse(depth + 1)? else { return None };
                    let value = self.parse(depth + 1)?;
                    if dict.len() < 4096 {
                        dict.push((key, value));
                    }
                }
            }
            b'<' => {
                self.at += 1;
                let mut digits = Vec::new();
                loop {
                    let byte = self.peek()?;
                    self.at += 1;
                    match byte {
                        b'>' => break,
                        b if b.is_ascii_hexdigit() => digits.push(hex_value(b)),
                        b if is_ws(b) => {}
                        _ => return None,
                    }
                }
                if digits.len() % 2 == 1 {
                    digits.push(0);
                }
                Some(Obj::Str(digits.chunks(2).map(|pair| pair[0] << 4 | pair[1]).collect()))
            }
            b'[' => {
                self.at += 1;
                let mut items = Vec::new();
                loop {
                    self.skip_ws();
                    if self.peek()? == b']' {
                        self.at += 1;
                        return Some(Obj::Arr(items));
                    }
                    let item = self.parse(depth + 1)?;
                    if items.len() < 100_000 {
                        items.push(item);
                    }
                }
            }
            b'0'..=b'9' | b'+' | b'-' | b'.' => {
                let number: f64 = std::str::from_utf8(self.word()).ok()?.parse().ok()?;
                // `12 0 R` is a reference: two whole numbers and an R.
                if number.fract() == 0.0 && number >= 0.0 {
                    let back = self.at;
                    self.skip_ws();
                    let generation = self.word();
                    if !generation.is_empty() && generation.iter().all(u8::is_ascii_digit) {
                        self.skip_ws();
                        if self.word() == b"R" {
                            return Some(Obj::Ref(number as u32));
                        }
                    }
                    self.at = back;
                }
                Some(Obj::Num(number))
            }
            b')' | b'>' | b']' | b'{' | b'}' => None,
            _ => {
                let word = self.word();
                if word.is_empty() {
                    self.at += 1;
                    return None;
                }
                Some(match word {
                    b"true" => Obj::Bool(true),
                    b"false" => Obj::Bool(false),
                    b"null" => Obj::Null,
                    other => Obj::Op(other.to_vec()),
                })
            }
        }
    }

    /// A `(…)` string, with its escapes and its balanced parentheses.
    fn literal(&mut self) -> Option<Vec<u8>> {
        self.at += 1;
        let mut out = Vec::new();
        let mut open = 1usize;
        loop {
            let byte = self.peek()?;
            self.at += 1;
            match byte {
                b'(' => {
                    open += 1;
                    out.push(byte);
                }
                b')' => {
                    open -= 1;
                    if open == 0 {
                        return Some(out);
                    }
                    out.push(byte);
                }
                b'\\' => {
                    let next = self.peek()?;
                    self.at += 1;
                    match next {
                        b'n' => out.push(b'\n'),
                        b'r' => out.push(b'\r'),
                        b't' => out.push(b'\t'),
                        b'b' => out.push(8),
                        b'f' => out.push(12),
                        b'0'..=b'7' => {
                            let mut value = (next - b'0') as u32;
                            for _ in 0..2 {
                                match self.peek() {
                                    Some(d @ b'0'..=b'7') => {
                                        value = value * 8 + (d - b'0') as u32;
                                        self.at += 1;
                                    }
                                    _ => break,
                                }
                            }
                            out.push(value as u8);
                        }
                        b'\r' => {
                            if self.peek() == Some(b'\n') {
                                self.at += 1;
                            }
                        }
                        b'\n' => {}
                        other => out.push(other),
                    }
                }
                _ => out.push(byte),
            }
        }
    }
}

fn hex_value(byte: u8) -> u8 {
    match byte {
        b'0'..=b'9' => byte - b'0',
        b'a'..=b'f' => byte - b'a' + 10,
        _ => byte - b'A' + 10,
    }
}

fn unescape_name(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'#' && i + 2 < raw.len() && raw[i + 1].is_ascii_hexdigit() && raw[i + 2].is_ascii_hexdigit() {
            out.push(hex_value(raw[i + 1]) << 4 | hex_value(raw[i + 2]));
            i += 3;
        } else {
            out.push(raw[i]);
            i += 1;
        }
    }
    out
}

/// The object number written before `obj` at `at`, when `at` starts the keyword of a header.
fn header_before(b: &[u8], at: usize) -> Option<u32> {
    if b.get(at + 3).is_some_and(|&next| !is_ws(next) && !is_delim(next)) {
        return None;
    }
    let mut i = at;
    let digits_back = |i: &mut usize| {
        let end = *i;
        while *i > 0 && b[*i - 1].is_ascii_digit() {
            *i -= 1;
        }
        (end > *i).then(|| (*i, end))
    };
    let ws_back = |i: &mut usize| {
        let end = *i;
        while *i > 0 && is_ws(b[*i - 1]) {
            *i -= 1;
        }
        end > *i
    };
    if !ws_back(&mut i) {
        return None;
    }
    digits_back(&mut i)?;
    if !ws_back(&mut i) {
        return None;
    }
    let (start, end) = digits_back(&mut i)?;
    if start > 0 && !is_ws(b[start - 1]) && !is_delim(b[start - 1]) {
        return None;
    }
    std::str::from_utf8(&b[start..end]).ok()?.parse().ok()
}

/// A stream's bytes after its `stream` keyword: by its direct `/Length` when that ends at
/// `endstream`, or else up to the next `endstream`. Returns the bytes and where they end.
fn stream_bytes<'a>(b: &'a [u8], dict: &Dict, mut start: usize) -> Option<(&'a [u8], usize)> {
    if b.get(start) == Some(&b'\r') {
        start += 1;
    }
    if b.get(start) == Some(&b'\n') {
        start += 1;
    }
    if let Some(Obj::Num(length)) = get(dict, b"Length") {
        let end = start.checked_add(*length as usize)?;
        if end <= b.len() {
            let mut after = Lexer::new(b, end);
            after.skip_ws();
            if b.get(after.at..after.at + 9) == Some(b"endstream") {
                return Some((&b[start..end], end));
            }
        }
    }
    let end = find(b, start, b"endstream")?;
    let mut trimmed = end;
    while trimmed > start && (b[trimmed - 1] == b'\n' || b[trimmed - 1] == b'\r') {
        trimmed -= 1;
    }
    Some((&b[start..trimmed], end))
}

pub struct Document {
    objects: BTreeMap<u32, Obj>,
    encrypted: bool,
}

impl Document {
    /// Every object in the file, a later definition replacing an earlier one, then those packed
    /// in object streams where no direct definition exists.
    pub fn read(b: &[u8]) -> Document {
        let mut objects = BTreeMap::new();
        let mut encrypted = false;
        let mut from = 0usize;
        while let Some(at) = find(b, from, b"obj") {
            from = at + 3;
            let Some(number) = header_before(b, at) else { continue };
            let mut lexer = Lexer::new(b, at + 3);
            let Some(mut obj) = lexer.parse(0) else { continue };
            lexer.skip_ws();
            if let Obj::Dict(dict) = &obj {
                if b.get(lexer.at..lexer.at + 6) == Some(b"stream") {
                    let Some((data, end)) = stream_bytes(b, dict, lexer.at + 6) else { continue };
                    from = end;
                    obj = Obj::Stream(dict.clone(), data.to_vec());
                }
            }
            if let Some(dict) = dict_of(&obj) {
                if get(dict, b"Type") == Some(&Obj::Name(b"XRef".to_vec())) && get(dict, b"Encrypt").is_some() {
                    encrypted = true;
                }
            }
            objects.insert(number, obj);
        }
        // The classic trailer names an encryption dictionary the same way.
        let mut from = 0usize;
        while let Some(at) = find(b, from, b"trailer") {
            from = at + 7;
            if let Some(Obj::Dict(dict)) = Lexer::new(b, at + 7).parse(0) {
                if get(&dict, b"Encrypt").is_some() {
                    encrypted = true;
                }
            }
        }
        let mut document = Document { objects, encrypted };
        document.unpack_object_streams();
        document
    }

    fn unpack_object_streams(&mut self) {
        let packed: Vec<(Dict, Vec<u8>)> = self
            .objects
            .values()
            .filter_map(|obj| match obj {
                Obj::Stream(dict, _) if get(dict, b"Type") == Some(&Obj::Name(b"ObjStm".to_vec())) => {
                    Some((dict.clone(), decode(obj)?))
                }
                _ => None,
            })
            .collect();
        for (dict, data) in packed {
            let (Some(Obj::Num(count)), Some(Obj::Num(first))) = (get(&dict, b"N"), get(&dict, b"First")) else {
                continue;
            };
            let mut lexer = Lexer::new(&data, 0);
            let mut entries = Vec::new();
            for _ in 0..(*count as usize).min(100_000) {
                let (Some(Obj::Num(number)), Some(Obj::Num(offset))) = (lexer.parse(0), lexer.parse(0)) else { break };
                entries.push((number as u32, offset as usize));
            }
            for (number, offset) in entries {
                if self.objects.contains_key(&number) {
                    continue;
                }
                let Some(at) = (*first as usize).checked_add(offset) else { continue };
                if let Some(obj) = Lexer::new(&data, at).parse(0) {
                    self.objects.insert(number, obj);
                }
            }
        }
    }

    fn resolve<'a>(&'a self, mut obj: &'a Obj) -> &'a Obj {
        for _ in 0..8 {
            match obj {
                Obj::Ref(number) => obj = self.objects.get(number).unwrap_or(&Obj::Null),
                _ => return obj,
            }
        }
        &Obj::Null
    }

    fn lookup<'a>(&'a self, dict: &'a Dict, key: &[u8]) -> &'a Obj {
        get(dict, key).map_or(&Obj::Null, |obj| self.resolve(obj))
    }

    /// Every page, in order, each with the resources it has or inherits.
    fn pages(&self) -> Option<Vec<(&Dict, Option<&Dict>)>> {
        let catalog = self.objects.values().find_map(|obj| {
            let dict = dict_of(obj)?;
            (get(dict, b"Type") == Some(&Obj::Name(b"Catalog".to_vec()))).then_some(dict)
        })?;
        let root = self.lookup(catalog, b"Pages");
        let mut out = Vec::new();
        let mut seen = BTreeSet::new();
        self.walk(root, None, &mut out, &mut seen, 0);
        (!out.is_empty()).then_some(out)
    }

    fn walk<'a>(
        &'a self,
        node: &'a Obj,
        inherited: Option<&'a Dict>,
        out: &mut Vec<(&'a Dict, Option<&'a Dict>)>,
        seen: &mut BTreeSet<*const Obj>,
        depth: usize,
    ) {
        if depth > DEPTH_MAX || out.len() >= 100_000 || !seen.insert(node as *const Obj) {
            return;
        }
        let Some(dict) = dict_of(node) else { return };
        let resources = match self.lookup(dict, b"Resources") {
            Obj::Dict(d) => Some(d),
            _ => inherited,
        };
        if let Obj::Arr(kids) = self.lookup(dict, b"Kids") {
            for kid in kids {
                self.walk(self.resolve(kid), resources, out, seen, depth + 1);
            }
        } else if get(dict, b"Type") != Some(&Obj::Name(b"Pages".to_vec())) {
            out.push((dict, resources));
        }
    }

    /// One page's text, its content streams read in order through its fonts.
    fn page_text(&self, page: &Dict, resources: Option<&Dict>) -> String {
        let mut content = Vec::new();
        let streams: Vec<&Obj> = match self.lookup(page, b"Contents") {
            Obj::Arr(parts) => parts.iter().map(|part| self.resolve(part)).collect(),
            single => vec![single],
        };
        for stream in streams {
            if let Some(data) = decode(stream) {
                content.extend_from_slice(&data);
                content.push(b'\n');
            }
        }
        let mut fonts = BTreeMap::new();
        if let Some(Obj::Dict(entries)) = resources.map(|r| self.lookup(r, b"Font")) {
            for (name, font) in entries {
                if let Some(dict) = dict_of(self.resolve(font)) {
                    fonts.insert(name.clone(), self.font(dict));
                }
            }
        }
        shown_text(&content, &fonts)
    }

    fn font(&self, dict: &Dict) -> Font {
        if let Some(cmap) = decode(self.lookup(dict, b"ToUnicode")) {
            return Font::from_cmap(&cmap);
        }
        let composite = get(dict, b"Subtype") == Some(&Obj::Name(b"Type0".to_vec()));
        let mut font = Font { width: if composite { 2 } else { 1 }, map: BTreeMap::new(), simple: !composite };
        if let Some(Obj::Arr(differences)) = dict_of(self.lookup(dict, b"Encoding")).map(|e| self.lookup(e, b"Differences")) {
            let mut code = 0u32;
            for item in differences {
                match item {
                    Obj::Num(n) => code = *n as u32,
                    Obj::Name(glyph) => {
                        if let Some(text) = glyph_text(glyph) {
                            font.map.insert(code, text);
                        }
                        code += 1;
                    }
                    _ => {}
                }
            }
        }
        font
    }
}

/// A stream's decoded bytes: raw, or inflated when its only filter is Flate. Anything else, or a
/// predictor, is not read.
fn decode(obj: &Obj) -> Option<Vec<u8>> {
    let Obj::Stream(dict, data) = obj else { return None };
    let filters: Vec<&[u8]> = match get(dict, b"Filter") {
        None => Vec::new(),
        Some(Obj::Name(name)) => vec![name.as_slice()],
        Some(Obj::Arr(names)) => names
            .iter()
            .map(|n| match n {
                Obj::Name(name) => Some(name.as_slice()),
                _ => None,
            })
            .collect::<Option<_>>()?,
        _ => return None,
    };
    if get(dict, b"DecodeParms").is_some_and(|p| dict_of(p).is_some_and(|d| get(d, b"Predictor").is_some())) {
        return None;
    }
    match filters.as_slice() {
        [] => Some(data.clone()),
        [b"FlateDecode"] | [b"Fl"] => decompress_to_vec_zlib_with_limit(data, INFLATED_MAX).ok(),
        _ => None,
    }
}

/// How a font's codes become characters.
struct Font {
    /// Bytes per code: 1 or 2.
    width: usize,
    map: BTreeMap<u32, String>,
    /// A simple font with no map of its own falls back to Latin text for its byte codes.
    simple: bool,
}

impl Font {
    fn from_cmap(cmap: &[u8]) -> Font {
        let mut font = Font { width: 1, map: BTreeMap::new(), simple: false };
        let mut lexer = Lexer::new(cmap, 0);
        let mut operands: Vec<Obj> = Vec::new();
        while lexer.at < cmap.len() {
            let Some(token) = lexer.parse(0) else {
                lexer.at += 1;
                continue;
            };
            match token {
                Obj::Op(op) => {
                    match op.as_slice() {
                        b"endcodespacerange" => {
                            if let Some(Obj::Str(low)) = operands.first() {
                                font.width = low.len().clamp(1, 2);
                            }
                        }
                        b"endbfchar" => {
                            for pair in operands.chunks(2) {
                                if let [Obj::Str(code), Obj::Str(text)] = pair {
                                    font.map.insert(code_of(code), utf16(text));
                                }
                            }
                        }
                        b"endbfrange" => {
                            for triple in operands.chunks(3) {
                                let [Obj::Str(low), Obj::Str(high), target] = triple else { continue };
                                let (low, high) = (code_of(low), code_of(high));
                                if high < low || high - low > 65_535 {
                                    continue;
                                }
                                for (step, code) in (low..=high).enumerate() {
                                    let text = match target {
                                        Obj::Str(first) => {
                                            let mut units = utf16_units(first);
                                            if let Some(last) = units.last_mut() {
                                                *last = last.wrapping_add(step as u16);
                                            }
                                            String::from_utf16_lossy(&units)
                                        }
                                        Obj::Arr(each) => match each.get(step) {
                                            Some(Obj::Str(text)) => utf16(text),
                                            _ => continue,
                                        },
                                        _ => continue,
                                    };
                                    font.map.insert(code, text);
                                }
                            }
                        }
                        _ => {}
                    }
                    operands.clear();
                }
                other => {
                    if operands.len() < 30_000 {
                        operands.push(other);
                    }
                }
            }
        }
        font
    }

    fn text(&self, bytes: &[u8]) -> String {
        let mut out = String::new();
        for code in bytes.chunks(self.width) {
            let value = code_of(code);
            if let Some(text) = self.map.get(&value) {
                out.push_str(text);
            } else if self.simple && self.width == 1 {
                if let Some(c) = latin(code[0]) {
                    out.push(c);
                }
            }
        }
        out
    }
}

fn code_of(bytes: &[u8]) -> u32 {
    bytes.iter().take(4).fold(0u32, |value, &byte| value << 8 | byte as u32)
}

fn utf16_units(bytes: &[u8]) -> Vec<u16> {
    bytes.chunks(2).map(|pair| u16::from_be_bytes([pair[0], *pair.get(1).unwrap_or(&0)])).collect()
}

fn utf16(bytes: &[u8]) -> String {
    String::from_utf16_lossy(&utf16_units(bytes))
}

/// A byte of a simple font with no map: printable ASCII and Latin-1, with the few WinAnsi
/// punctuation marks a document is likely to use. Control bytes say nothing.
fn latin(byte: u8) -> Option<char> {
    match byte {
        0x20..=0x7e | 0xa0..=0xff => Some(byte as char),
        0x91 => Some('\u{2018}'),
        0x92 => Some('\u{2019}'),
        0x93 => Some('\u{201c}'),
        0x94 => Some('\u{201d}'),
        0x95 => Some('\u{2022}'),
        0x96 => Some('\u{2013}'),
        0x97 => Some('\u{2014}'),
        0x80 => Some('\u{20ac}'),
        _ => None,
    }
}

/// The character a glyph name stands for, for the names a `Differences` array mostly uses.
fn glyph_text(glyph: &[u8]) -> Option<String> {
    if glyph.len() == 1 && glyph[0].is_ascii_alphabetic() {
        return Some((glyph[0] as char).to_string());
    }
    const DIGITS: [&[u8]; 10] = [b"zero", b"one", b"two", b"three", b"four", b"five", b"six", b"seven", b"eight", b"nine"];
    if let Some(digit) = DIGITS.iter().position(|name| *name == glyph) {
        return Some(digit.to_string());
    }
    let c = match glyph {
        b"space" => ' ',
        b"period" => '.',
        b"comma" => ',',
        b"colon" => ':',
        b"semicolon" => ';',
        b"hyphen" | b"minus" => '-',
        b"slash" => '/',
        b"percent" => '%',
        b"parenleft" => '(',
        b"parenright" => ')',
        b"quoteright" => '\u{2019}',
        b"quoteleft" => '\u{2018}',
        _ => return None,
    };
    Some(c.to_string())
}

fn newline(out: &mut String) {
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
}

fn space(out: &mut String) {
    if !out.is_empty() && !out.ends_with([' ', '\n']) {
        out.push(' ');
    }
}

/// The text a content stream shows, a line where the text moves down.
fn shown_text(content: &[u8], fonts: &BTreeMap<Vec<u8>, Font>) -> String {
    let fallback = Font { width: 1, map: BTreeMap::new(), simple: true };
    let mut out = String::new();
    let mut lexer = Lexer::new(content, 0);
    let mut operands: Vec<Obj> = Vec::new();
    let mut font: &Font = &fallback;
    let mut last_y: Option<f64> = None;
    while lexer.at < content.len() && out.len() < PAGE_TEXT_MAX * 4 {
        let Some(token) = lexer.parse(0) else {
            lexer.at += 1;
            continue;
        };
        let Obj::Op(op) = token else {
            if operands.len() < 64 {
                operands.push(token);
            }
            continue;
        };
        let num = |i: usize| match operands.get(i) {
            Some(Obj::Num(n)) => Some(*n),
            _ => None,
        };
        match op.as_slice() {
            b"Tf" => {
                if let Some(Obj::Name(name)) = operands.first() {
                    font = fonts.get(name).unwrap_or(&fallback);
                }
            }
            b"Td" | b"TD" => {
                if num(1).is_some_and(|ty| ty.abs() > 0.01) {
                    newline(&mut out);
                }
            }
            b"Tm" => {
                if let Some(y) = num(5) {
                    if last_y.is_some_and(|last| (last - y).abs() > 0.5) {
                        newline(&mut out);
                    }
                    last_y = Some(y);
                }
            }
            b"T*" => newline(&mut out),
            b"Tj" | b"'" | b"\"" => {
                if op != b"Tj" {
                    newline(&mut out);
                }
                if let Some(Obj::Str(bytes)) = operands.last() {
                    out.push_str(&font.text(bytes));
                }
            }
            b"TJ" => {
                if let Some(Obj::Arr(items)) = operands.first() {
                    for item in items {
                        match item {
                            Obj::Str(bytes) => out.push_str(&font.text(bytes)),
                            Obj::Num(gap) if *gap < -180.0 => space(&mut out),
                            _ => {}
                        }
                    }
                }
            }
            b"ET" => space(&mut out),
            b"BI" => {
                // An inline image: its bytes run from ID to EI and are not text.
                let Some(id) = find(content, lexer.at, b"ID") else { break };
                let mut at = id + 2;
                loop {
                    let Some(ei) = find(content, at, b"EI") else { return finish(out) };
                    let before = ei.checked_sub(1).map(|i| content[i]);
                    let after = content.get(ei + 2).copied();
                    if before.is_some_and(is_ws) && after.is_none_or(|b| is_ws(b) || is_delim(b)) {
                        lexer.at = ei + 2;
                        break;
                    }
                    at = ei + 2;
                }
            }
            _ => {}
        }
        operands.clear();
    }
    finish(out)
}

/// Lines trimmed, runs of blank lines folded, and the length bounded on a character boundary.
fn finish(text: String) -> String {
    let mut out = String::new();
    let mut blank = 0;
    for line in text.lines() {
        let line = line.trim_end();
        if line.trim().is_empty() {
            blank += 1;
            if blank > 1 {
                continue;
            }
        } else {
            blank = 0;
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(line);
    }
    let out = out.trim().to_string();
    match out.char_indices().nth(PAGE_TEXT_MAX) {
        Some((cut, _)) => out[..cut].to_string(),
        None => out,
    }
}

/// The file's pages as the vocabulary's JSON, or `None` for a file it cannot read.
pub fn render(bytes: &[u8]) -> Option<Value> {
    if !bytes.starts_with(b"%PDF-") {
        return None;
    }
    let document = Document::read(bytes);
    if document.encrypted {
        return None;
    }
    let pages = document.pages()?;
    let shown: Vec<Value> = pages
        .iter()
        .take(PAGES_SHOWN)
        .map(|(page, resources)| json!({ "text": document.page_text(page, *resources) }))
        .collect();
    Some(json!({ "kind": "pages", "total": pages.len(), "pages": shown }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use miniz_oxide::deflate::compress_to_vec_zlib;

    fn object(number: u32, body: &[u8]) -> Vec<u8> {
        [format!("{number} 0 obj\n").as_bytes(), body, b"\nendobj\n"].concat()
    }

    fn stream(number: u32, extra: &str, data: &[u8]) -> Vec<u8> {
        object(
            number,
            &[format!("<< /Length {}{extra} >>\nstream\n", data.len()).as_bytes(), data, b"\nendstream"].concat(),
        )
    }

    fn pdf(objects: &[Vec<u8>]) -> Vec<u8> {
        [b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n".to_vec(), objects.concat(), b"trailer\n<< /Root 1 0 R >>\n%%EOF\n".to_vec()].concat()
    }

    fn text_of(file: &[u8]) -> Vec<String> {
        let value = render(file).expect("readable");
        value["pages"].as_array().unwrap().iter().map(|p| p["text"].as_str().unwrap().to_string()).collect()
    }

    fn one_page(content: Vec<u8>, font: &[u8]) -> Vec<u8> {
        pdf(&[
            object(1, b"<< /Type /Catalog /Pages 2 0 R >>"),
            object(2, b"<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 4 0 R >> >> >>"),
            object(3, b"<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>"),
            object(4, font),
            content,
        ])
    }

    const HELVETICA: &[u8] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";

    #[test]
    fn reads_a_simple_page_line_by_line_with_inherited_fonts() {
        let content = stream(5, "", b"BT /F1 12 Tf 72 700 Td (HbA1c 6.1\\%) Tj 0 -14 Td (Second \\(line\\)) Tj ET");
        assert_eq!(text_of(&one_page(content, HELVETICA)), ["HbA1c 6.1%\nSecond (line)"]);
    }

    #[test]
    fn inflates_a_compressed_stream_and_spaces_a_wide_gap() {
        let raw = b"BT /F1 10 Tf [(Fasting)-250(glucose)] TJ T* (Next) Tj ET";
        let content = stream(5, " /Filter /FlateDecode", &compress_to_vec_zlib(raw, 6));
        assert_eq!(text_of(&one_page(content, HELVETICA)), ["Fasting glucose\nNext"]);
    }

    #[test]
    fn maps_two_byte_codes_through_a_to_unicode_cmap() {
        let cmap = b"/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n2 beginbfchar <0001> <0928> <0002> <0947> endbfchar\n1 beginbfrange <0010> <0012> <0041> endbfrange\nendcmap end end";
        let file = pdf(&[
            object(1, b"<< /Type /Catalog /Pages 2 0 R >>"),
            object(2, b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
            object(3, b"<< /Type /Page /Resources << /Font << /F2 4 0 R >> >> /Contents 5 0 R >>"),
            object(4, b"<< /Type /Font /Subtype /Type0 /BaseFont /Noto /ToUnicode 6 0 R >>"),
            stream(5, "", b"BT /F2 11 Tf [<00010002> -300 <0001>] TJ 0 -12 Td <001000110012> Tj ET"),
            stream(6, "", cmap),
        ]);
        assert_eq!(text_of(&file), ["\u{928}\u{947} \u{928}\nABC"]);
    }

    #[test]
    fn finds_pages_packed_in_an_object_stream() {
        // Three objects at offsets 0, 40 and 90 from /First, padded with spaces between.
        let mut data = b"1 0 2 40 3 90 ".to_vec();
        let first = data.len();
        let mut bodies = vec![b' '; 130];
        for (at, text) in [
            (0usize, &b"<< /Type /Catalog /Pages 2 0 R >>"[..]),
            (40, b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
            (90, b"<< /Type /Page /Contents 5 0 R >>"),
        ] {
            bodies[at..at + text.len()].copy_from_slice(text);
        }
        data.extend(bodies);
        let file = pdf(&[
            stream(7, &format!(" /Type /ObjStm /N 3 /First {first} /Filter /FlateDecode"), &compress_to_vec_zlib(&data, 6)),
            stream(5, "", b"BT (Packed) Tj ET"),
        ]);
        assert_eq!(text_of(&file), ["Packed"]);
    }

    #[test]
    fn counts_every_page_and_gives_a_scan_empty_text() {
        let file = pdf(&[
            object(1, b"<< /Type /Catalog /Pages 2 0 R >>"),
            object(2, b"<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>"),
            object(3, b"<< /Type /Page /Contents 5 0 R >>"),
            object(4, b"<< /Type /Page >>"),
            stream(5, "", b"q 612 0 0 792 0 0 cm /Im1 Do Q"),
        ]);
        let value = render(&file).unwrap();
        assert_eq!(value["total"], 2);
        assert_eq!(text_of(&file), ["", ""]);
    }

    #[test]
    fn refuses_an_encrypted_file_a_file_with_no_pages_and_not_a_pdf() {
        let mut locked = one_page(stream(5, "", b"BT (x) Tj ET"), HELVETICA);
        locked.extend(b"trailer\n<< /Root 1 0 R /Encrypt 9 0 R >>\n");
        assert_eq!(render(&locked), None);
        assert_eq!(render(&pdf(&[object(1, b"<< /Type /Catalog >>")])), None);
        assert_eq!(render(b"%PDF-1.4 garbage ( (( [[ <<"), None);
        assert_eq!(render(b"not a pdf"), None);
    }

    #[test]
    fn survives_a_page_tree_that_loops() {
        let file = pdf(&[
            object(1, b"<< /Type /Catalog /Pages 2 0 R >>"),
            object(2, b"<< /Type /Pages /Kids [2 0 R 3 0 R] >>"),
            object(3, b"<< /Type /Page /Contents 5 0 R >>"),
            stream(5, "", b"BT (Once) Tj ET"),
        ]);
        assert_eq!(text_of(&file), ["Once"]);
    }

    #[test]
    fn skips_an_inline_image_and_bounds_a_page_s_text() {
        let content = stream(5, "", b"BI /W 2 /H 1 /BPC 8 /CS /G ID \x00(Tj)\x01 EI BT (After) Tj ET");
        assert_eq!(text_of(&one_page(content, HELVETICA)), ["After"]);
        let long = format!("BT ({}) Tj ET", "a".repeat(PAGE_TEXT_MAX + 50));
        let text = text_of(&one_page(stream(5, "", long.as_bytes()), HELVETICA));
        assert_eq!(text[0].chars().count(), PAGE_TEXT_MAX);
    }
}
