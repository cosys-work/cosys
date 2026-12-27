---
name: cosys-plugin-pdf
description: Read the text of a PDF's pages with cosys-plugin-pdf, as a Rust library or as the PDF plugin of @cosys/plugins. Use when an app needs a PDF's text on the device, for search or for a screen reader, or when a PDF is refused.
---

# cosys-plugin-pdf

It reads each page's text. It draws nothing, and it ignores JavaScript and embedded files.

```rust
use cosys_plugin_pdf::pdf::{render, PAGES_SHOWN};

fn main() {
    assert!(render(b"not a pdf").is_none());
    if let Some(document) = render(&std::fs::read("letter.pdf").unwrap_or_default()) {
        println!("{} pages, first {} read", document["total"], PAGES_SHOWN);
        println!("{}", document["pages"][0]["text"]);
    }
}
```

## In a TypeScript app

`@cosys/plugins` ships this module built and pinned as `PDF` in `@cosys/plugins/core`. Load it with
`loadPlugin`, and check its output with `@cosys/plugins/render`. You need the crate only to use it from
Rust or to change it.

## Rules

- An encrypted file gives `None`, and so does one with no readable pages.
- A scanned page has no text. An empty `text` means that, so say so to the reader.
- It reads the first 100 pages and up to 20,000 characters of each. `total` is the real page count.

More: [cosys-plugin-pdf on crates.io](https://crates.io/crates/cosys-plugin-pdf).
