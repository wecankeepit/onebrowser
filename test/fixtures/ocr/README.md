Two scanned documents with invented words, drawn by `docs/public-copy/scans.swift`: one page and three pages, each page a grey picture with no text
layer, and each page's words beside it (`*.vision.txt`). `test/ocr.test.ts` checks that `scripts/ocr` agrees with that text, not that it equals it.
The OCR canary (`src/ocr/canary.ts`) reads `K953175.pdf` page 1 before the engine is trusted.
