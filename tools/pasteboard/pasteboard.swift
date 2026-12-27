// The seat runner's pasteboard (card r1; the manager's rulings in plan d34cfbb): put stdin on the general pasteboard
// for this host only (NSPasteboard.ContentsOptions.currentHostOnly, macOS 12+), so a seat's input is never offered to
// Universal Clipboard and the owner's MacBook. An empty stdin clears the pasteboard. Exit 0 when it is set (or
// cleared), 1 when AppKit refused. Built by scripts/install.sh, and by scripts/safe-restart.sh when missing or older
// than this source; without it the runner types, up to its limit, and refuses above.
//
// `pasteboard --read-image FILE` (card a1-2, plan 94d0331): writes the pasteboard's image to FILE as PNG, its PNG data
// as it is, else its TIFF data converted; exit 0 when written, 2 when the pasteboard holds no image, 3 when it is over
// 20 MB, 1 when the write failed. Reads only; the caller clears the pasteboard and removes FILE.
//
// `pasteboard --write-file FILE` (card f1, plan c4e6864): puts a reference to FILE (its file URL) on the general
// pasteboard for this host only, as Finder copies a file, so a paste puts that file into a site's box. Exit 0 when set,
// 2 when FILE is not a regular file, 3 when it is over 50 MB, 1 when AppKit refused.
//
// `pasteboard --write-image FILE` (card u1, plan 0f0eabd): puts FILE's PNG data on the general pasteboard for this host
// only, as the text write does, so an image to paste into a site's box is never offered to Universal Clipboard. Exit 0
// when set, 2 when FILE is not a PNG, 3 when it is over 20 MB, 1 when it could not be read or AppKit refused.
import AppKit

let args = CommandLine.arguments
if args.count == 3 && args[1] == "--write-image" {
  guard let data = FileManager.default.contents(atPath: args[2]) else { exit(1) }
  if data.count > 20 * 1024 * 1024 { exit(3) }
  let magic: [UInt8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if data.count < 8 || [UInt8](data.prefix(8)) != magic { exit(2) }
  let board = NSPasteboard.general
  _ = board.prepareForNewContents(with: .currentHostOnly)
  exit(board.setData(data, forType: .png) ? 0 : 1)
}
if args.count == 3 && args[1] == "--write-file" {
  let url = URL(fileURLWithPath: args[2])
  guard let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]), values.isRegularFile == true else { exit(2) }
  if (values.fileSize ?? 0) > 50 * 1024 * 1024 { exit(3) }
  let board = NSPasteboard.general
  _ = board.prepareForNewContents(with: .currentHostOnly)
  // The data itself, not a writer read later: this process ends at once (writeObjects with an NSURL left nothing).
  let wrote = board.setString(url.absoluteString, forType: .fileURL)
    && board.setPropertyList([url.path], forType: NSPasteboard.PasteboardType("NSFilenamesPboardType"))
  exit(wrote ? 0 : 1)
}
if args.count == 3 && args[1] == "--read-image" {
  let board = NSPasteboard.general
  var image = board.data(forType: .png)
  if image == nil, let tiff = board.data(forType: .tiff), let rep = NSBitmapImageRep(data: tiff) {
    image = rep.representation(using: .png, properties: [:])
  }
  guard let data = image else { exit(2) }
  if data.count > 20 * 1024 * 1024 { exit(3) }
  do {
    try data.write(to: URL(fileURLWithPath: args[2]))
  } catch {
    exit(1)
  }
  exit(0)
}

let data = FileHandle.standardInput.readDataToEndOfFile()
let text = String(decoding: data, as: UTF8.self)
let board = NSPasteboard.general
_ = board.prepareForNewContents(with: .currentHostOnly)
if text.isEmpty { exit(0) }
exit(board.setString(text, forType: .string) ? 0 : 1)
