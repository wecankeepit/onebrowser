// Card H1 (contract proposals/home-fetch.md §9.4): the macOS implementation of the local OCR command, built from googlong's bench runner
// (fixtures/ocr-bench-fda: vision.swift). Apple Vision at its accurate level, English, language correction on, over each page of a PDF rendered at
// 300 dpi in grey, as the bench rendered them with `pdftoppm -r 300 -gray`.
//
// usage: ocr-vision <pdf> [--max-pages N]
// Prints one JSON object on stdout and exits 0:
//   {"engine":"vision-accurate","dpi":300,"pageCount":N,"pagesRead":n,"truncated":false,"pages":[{"page":1,"text":"…"}]}
// On failure prints {"error":"<code>","message":"…"} and exits 1 (unreadable_pdf, bad_arguments, render_failed).
import Foundation
import Vision
import CoreGraphics

func fail(_ code: String, _ message: String) -> Never {
  let object: [String: Any] = ["error": code, "message": message]
  if let data = try? JSONSerialization.data(withJSONObject: object) { FileHandle.standardOutput.write(data); print("") }
  exit(1)
}

var path: String? = nil
var maxPages = 200
var index = 1
let args = CommandLine.arguments
while index < args.count {
  if args[index] == "--max-pages", index + 1 < args.count, let n = Int(args[index + 1]), n >= 1 { maxPages = n; index += 2; continue }
  if path == nil, !args[index].hasPrefix("--") { path = args[index]; index += 1; continue }
  fail("bad_arguments", "usage: ocr-vision <pdf> [--max-pages N]")
}
guard let pdfPath = path else { fail("bad_arguments", "usage: ocr-vision <pdf> [--max-pages N]") }

let dpi: CGFloat = 300
/// A page this large in pixels is rendered at a lower resolution that fits (a poster must not take the machine's memory).
let maxPixels: CGFloat = 120_000_000

guard let document = CGPDFDocument(URL(fileURLWithPath: pdfPath) as CFURL) else { fail("unreadable_pdf", "not a PDF this machine can open") }
if document.isEncrypted && !document.unlockWithPassword("") { fail("unreadable_pdf", "the PDF is encrypted") }
let pageCount = document.numberOfPages
if pageCount < 1 { fail("unreadable_pdf", "the PDF has no pages") }

func render(_ page: CGPDFPage) -> CGImage? {
  let box = page.getBoxRect(.cropBox)
  let turned = page.rotationAngle % 180 != 0
  let width = turned ? box.height : box.width
  let height = turned ? box.width : box.height
  if width < 1 || height < 1 { return nil }
  var scale = dpi / 72
  if width * scale * height * scale > maxPixels { scale = (maxPixels / (width * height)).squareRoot() }
  let w = Int((width * scale).rounded()), h = Int((height * scale).rounded())
  guard w >= 1, h >= 1,
        let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return nil }
  let rect = CGRect(x: 0, y: 0, width: CGFloat(w), height: CGFloat(h))
  context.interpolationQuality = .high
  context.setFillColor(gray: 1, alpha: 1)
  context.fill(rect)
  // getDrawingTransform centres a page in a larger rect at 72 dpi and does not scale it up, so the scale is ours and the rect it is given is the page's own size
  // (turned by the page's rotation): what is left is the translation and rotation.
  context.scaleBy(x: scale, y: scale)
  context.concatenate(page.getDrawingTransform(.cropBox, rect: CGRect(x: 0, y: 0, width: width, height: height), rotate: 0, preserveAspectRatio: true))
  context.drawPDFPage(page)
  return context.makeImage()
}

/// Vision's first request after a cold start has come back with nothing and no error (the first run on a Mac, 13 s): a failed perform is tried
/// once more, and a page whose results never came is an error, never an empty page. A blank page (results, none of them text) is an empty text.
func recognise(_ image: CGImage) -> String? {
  for _ in 0..<2 {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.recognitionLanguages = ["en-US"]
    do { try VNImageRequestHandler(cgImage: image, options: [:]).perform([request]) } catch { continue }
    if let results = request.results { return results.compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n") }
  }
  return nil
}

var pages: [[String: Any]] = []
let last = min(pageCount, maxPages)
for number in 1...last {
  guard let page = document.page(at: number) else { fail("render_failed", "page \(number) could not be read") }
  var text: String? = nil
  autoreleasepool {
    guard let image = render(page) else { return }
    text = recognise(image)
  }
  guard let said = text else { fail("render_failed", "page \(number) could not be rendered or recognised") }
  pages.append(["page": number, "text": said])
}

let result: [String: Any] = ["engine": "vision-accurate", "dpi": Int(dpi), "pageCount": pageCount, "pagesRead": pages.count, "truncated": pageCount > last, "pages": pages]
guard let data = try? JSONSerialization.data(withJSONObject: result, options: [.withoutEscapingSlashes]) else { fail("render_failed", "the result could not be written") }
FileHandle.standardOutput.write(data)
print("")
