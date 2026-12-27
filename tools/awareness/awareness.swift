/*
 * The awareness panel: what the daemon is doing, on the mini's own desktop.
 *
 * The owner sits at this machine while the daemon works on the display
 * beside them, and until now the only way to know whether anything was
 * happening was to go and look at three browser windows. This is the thing
 * that says so at a glance: one row per profile, name, state, what it is doing
 * right now, and the challenge in amber when a person is needed.
 *
 * It must never take the keyboard or swallow a click, which is the whole point
 * of the M13 work it belongs to. That is four properties together, and all four
 * are load-bearing:
 *
 *   .nonactivatingPanel      showing it does not activate this process
 *   canBecomeKey = false     it can never become the key window
 *   ignoresMouseEvents       clicks pass through to whatever is underneath
 *   .canJoinAllSpaces        switching Spaces does not leave it behind
 *
 * Because clicks pass through, a row cannot be tappable. So each row prints the
 * path to its live view instead and the owner types it — worse than a click,
 * and better than a panel that steals one.
 *
 * Black and low contrast on purpose. It sits in the corner of a desk the
 * owner is working at; anything brighter is a thing to look away from.
 */
import AppKit
import Foundation

// MARK: - what the daemon tells us

struct Row: Decodable {
    let profile: String
    let state: String
    let doing: String?
    let challenge: String?
    let liveUrl: String
    /**
     * "4 sites, 1 signed out", M22, or absent.
     *
     * Optional so an older panel talking to a newer daemon — or the other way
     * round — keeps working: Swift's synthesised decoder uses
     * `decodeIfPresent` for an Optional, and ignores keys it does not know.
     * The panel is a convenience; nothing should depend on the two being
     * rebuilt together.
     */
    let sites: String?
}

struct Document: Decodable {
    let busy: Bool
    let rows: [Row]
}

// MARK: - arguments

let args = CommandLine.arguments
func value(_ name: String, _ fallback: String) -> String {
    guard let i = args.firstIndex(of: name), i + 1 < args.count else { return fallback }
    return args[i + 1]
}
func number(_ name: String, _ fallback: Double) -> Double {
    Double(value(name, "")) ?? fallback
}

let endpoint = value("--url", "http://127.0.0.1:7700/api/awareness")
let token = ProcessInfo.processInfo.environment["ONEBROWSER_TOKEN"] ?? ""
let mode = value("--mode", "activity")          // activity | always
let corner = value("--corner", "top-right")
let panelWidth = number("--width", 360)
let screenIndex = value("--display", "main")
let pollMs = number("--interval-ms", 700)
/** How long the panel stays up after the last thing ends, in activity mode. */
let lingerS = number("--linger-seconds", 3)

// MARK: - the panel

let app = NSApplication.shared
// Accessory: no Dock tile, no menu bar, and nothing that can be activated.
app.setActivationPolicy(.accessory)

final class PassThroughPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

let panel = PassThroughPanel(
    contentRect: NSRect(x: 0, y: 0, width: panelWidth, height: 80),
    styleMask: [.borderless, .nonactivatingPanel],
    backing: .buffered,
    defer: false)
panel.isFloatingPanel = true
panel.level = .floating
panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
panel.ignoresMouseEvents = true
panel.hasShadow = true
panel.isOpaque = false
panel.backgroundColor = .clear
panel.hidesOnDeactivate = false

let root = NSView(frame: panel.contentRect(forFrameRect: panel.frame))
root.wantsLayer = true
root.layer?.backgroundColor = NSColor.black.withAlphaComponent(0.92).cgColor
root.layer?.cornerRadius = 10
root.layer?.borderWidth = 1
root.layer?.borderColor = NSColor(white: 1, alpha: 0.10).cgColor
panel.contentView = root

let text = NSTextField(labelWithString: "")
text.isEditable = false
text.isSelectable = false
text.font = NSFont.monospacedSystemFont(ofSize: 11, weight: .regular)
// Low contrast: legible at a glance, not a thing to look away from.
text.textColor = NSColor(white: 0.72, alpha: 1)
text.backgroundColor = .clear
text.lineBreakMode = .byTruncatingTail
text.maximumNumberOfLines = 0
root.addSubview(text)

/// The chosen display, in AppKit's own coordinates.
func targetScreen() -> NSScreen? {
    let screens = NSScreen.screens
    if let index = Int(screenIndex), index >= 0, index < screens.count { return screens[index] }
    if screenIndex == "last" {
        // The display the profile windows are parked on.
        return screens.first(where: { $0 != NSScreen.main }) ?? screens.first
    }
    /*
     * "main", and the default, because the windows are parked on the *other*
     * display on purpose. A panel that followed them would be a status light in
     * the room the owner is not in; the whole reason it exists separately
     * from the idle pages is to be where they are working.
     */
    return NSScreen.main ?? screens.first
}

func place(height: CGFloat) {
    guard let screen = targetScreen() else { return }
    let frame = screen.visibleFrame
    let inset: CGFloat = 16
    let x = corner.hasSuffix("left") ? frame.minX + inset : frame.maxX - panelWidth - inset
    let y = corner.hasPrefix("top") ? frame.maxY - height - inset : frame.minY + inset
    panel.setFrame(NSRect(x: x, y: y, width: panelWidth, height: height), display: true)
    text.frame = NSRect(x: 12, y: 10, width: panelWidth - 24, height: height - 20)
}

/// One row, laid out so the columns line up in a monospaced font.
func line(_ row: Row) -> NSAttributedString {
    let name = row.profile.padding(toLength: min(12, max(row.profile.count, 12)), withPad: " ", startingAt: 0)
    let body: String
    let colour: NSColor
    if let challenge = row.challenge {
        body = challenge
        colour = NSColor(red: 0.88, green: 0.70, blue: 0.25, alpha: 1)
    } else if let doing = row.doing {
        body = doing
        colour = NSColor(white: 0.86, alpha: 1)
    } else {
        body = "idle · \(row.state)"
        colour = NSColor(white: 0.45, alpha: 1)
    }
    // The sites line rides on the profile's row rather than becoming rows of
    // its own: the panel's one promise is that it scales, and a shared-session
    // profile with 55 sites would otherwise be 55 lines on the desktop.
    let tail = row.sites.map { " · \($0)" } ?? ""
    let text = "\(name) \(body)\(tail)\n\(String(repeating: " ", count: 13))\(row.liveUrl)\n"
    let attributed = NSMutableAttributedString(string: text)
    attributed.addAttribute(.foregroundColor, value: colour,
                            range: NSRange(location: 0, length: text.count))
    // The live view path is furniture, not news.
    if let pathRange = text.range(of: row.liveUrl) {
        attributed.addAttribute(.foregroundColor, value: NSColor(white: 0.34, alpha: 1),
                                range: NSRange(pathRange, in: text))
    }
    return attributed
}

var lastBusyAt = Date.distantPast

func render(_ document: Document) {
    if document.busy { lastBusyAt = Date() }
    let wanted = mode == "always" || document.busy
        || Date().timeIntervalSince(lastBusyAt) < lingerS
    guard wanted else {
        panel.orderOut(nil)
        return
    }

    let body = NSMutableAttributedString()
    for row in document.rows { body.append(line(row)) }
    text.attributedStringValue = body
    let height = max(40, CGFloat(document.rows.count) * 30 + 20)
    place(height: height)
    // orderFrontRegardless, not makeKeyAndOrderFront: showing it must not
    // activate this process, which is the property the whole milestone is about.
    panel.orderFrontRegardless()
}

func poll() {
    guard let url = URL(string: endpoint) else { return }
    var request = URLRequest(url: url, timeoutInterval: 3)
    if !token.isEmpty { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    URLSession.shared.dataTask(with: request) { data, _, _ in
        guard let data, let document = try? JSONDecoder().decode(Document.self, from: data) else {
            // The daemon is restarting or gone. Say nothing rather than lie.
            DispatchQueue.main.async { panel.orderOut(nil) }
            return
        }
        DispatchQueue.main.async { render(document) }
    }.resume()
}

let timer = Timer(timeInterval: pollMs / 1000.0, repeats: true) { _ in poll() }
RunLoop.main.add(timer, forMode: .common)
poll()
app.run()
