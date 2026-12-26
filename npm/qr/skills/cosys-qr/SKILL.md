---
name: cosys-qr
description: Encode text as a QR code with @cosys/qr, a dependency-free encoder that returns the module matrix. Use when an app needs to draw a QR code as SVG, canvas or terminal output, or when a QrTooLongError appears.
---

# @cosys/qr

`encodeQr(text)` gives a matrix of dark and light modules. Drawing them is yours.

```ts
import { encodeQr, QrTooLongError, sizeOf } from '@cosys/qr';

const symbol = encodeQr('https://example.org');
symbol.version; // => 2
symbol.size === sizeOf(symbol.version); // => true
symbol.modules[0]?.[0]; // => true

const quiet = 4; // modules of white on every side, which scanners need
const side = symbol.size + 2 * quiet;
const dark = symbol.modules.flatMap((row, y) =>
  row.flatMap((on, x) => (on ? [`M${x + quiet} ${y + quiet}h1v1h-1z`] : [])),
);
const svg =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}">` +
  `<path fill="#fff" d="M0 0h${side}v${side}H0z"/><path d="${dark.join('')}"/></svg>`;
svg.startsWith('<svg'); // => true
```

It holds up to 666 bytes of UTF-8, and throws past that:

```ts
encodeQr('x'.repeat(667)); // throws QrTooLongError
```

## Rules

- `modules` is indexed `[row][column]`, so `[y][x]`. The quiet zone is not in it: add four modules.
- Draw dark on light. Many scanners fail on an inverted symbol.
- The encoder is byte mode at level M, versions 1 to 20, and has no option to change them. Shorten the
  text when it is too long.
- Pass `mask` in tests only, to compare with another encoder. Two right encoders may pick two masks.

More: [README](../../README.md).
