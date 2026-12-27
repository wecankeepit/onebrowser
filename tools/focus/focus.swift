/*
 * The frontmost application: read it, watch it, hand it back.
 *
 * M13's rule — "the daemon's Chrome never becomes the frontmost app except
 * during a hand-off the owner asked for" — is only worth stating if it can
 * be falsified, and the only honest way to falsify it is to watch the thing
 * the owner would notice: which application macOS considers frontmost.
 *
 * One tool rather than three, because all three jobs are the same question
 * asked at different rates. `watch` samples on an interval and is the test's
 * instrument. `now` answers once and is what the focus guard records before an
 * operation that might activate Chrome. `activate` hands focus back to a pid
 * when the guard finds it was taken.
 *
 * It never takes focus itself: an accessory-policy app has no Dock tile and no
 * main menu and cannot be activated, so running it does not perturb the thing
 * it measures. It records; it does not judge. Deciding that a given pid is
 * "the daemon's Chrome" belongs to the caller, which knows, and not here.
 */
import AppKit
import Foundation

let args = CommandLine.arguments
let command = args.count > 1 ? args[1] : "now"

func flag(_ name: String, _ fallback: Double) -> Double {
    guard let i = args.firstIndex(of: name), i + 1 < args.count else { return fallback }
    return Double(args[i + 1]) ?? fallback
}

/**
 * No NSApplication.
 *
 * This used to create one, set it to .accessory, and then drive a RunLoop
 * directly instead of calling `NSApp.run()`. AppKit does not like that: the
 * process stopped sampling after about 87 seconds, twice, silently and with a
 * zero exit — long enough to look like a completed measurement of a suite that
 * was still running. A command-line tool with no bundle never becomes frontmost
 * anyway, which was the only reason the accessory policy was there, and
 * NSWorkspace answers perfectly well without an application object.
 */

/**
 * Hold off App Nap for the whole run.
 *
 * An accessory app with no window is exactly what macOS decides is idle, and
 * when it naps its timers stop. The first acceptance run sampled for 85 seconds
 * of a 230-second suite and stopped without an error — a measurement that ends
 * early and says nothing is worse than one that fails, because it looks like
 * evidence.
 */
let activity = ProcessInfo.processInfo.beginActivity(
    options: [.userInitiated, .idleSystemSleepDisabled],
    reason: "sampling the frontmost application")
_ = activity

func line() -> String {
    let front = NSWorkspace.shared.frontmostApplication
    let payload: [String: Any] = [
        "t": Int(Date().timeIntervalSince1970 * 1000),
        "pid": front?.processIdentifier ?? -1,
        "bundle": front?.bundleIdentifier ?? "",
        "name": front?.localizedName ?? "",
    ]
    let data = (try? JSONSerialization.data(withJSONObject: payload)) ?? Data()
    return String(data: data, encoding: .utf8) ?? "{}"
}

switch command {
case "now":
    print(line())

case "activate":
    // Hand the keyboard back to whoever had it. Not an error if that process
    // has since exited: the owner has moved on, and forcing focus somewhere
    // they did not choose would be its own interruption.
    guard args.count > 2, let pid = Int32(args[2]) else {
        FileHandle.standardError.write("usage: focus activate <pid>\n".data(using: .utf8)!)
        exit(2)
    }
    guard let target = NSRunningApplication(processIdentifier: pid) else {
        print("{\"activated\":false,\"reason\":\"gone\"}")
        exit(0)
    }
    let ok = target.activate(options: [])
    print("{\"activated\":\(ok),\"pid\":\(pid)}")

case "watch":
    let intervalMs = flag("--interval-ms", 100)
    let durationS = flag("--seconds", 30)
    var samples = 0
    let started = Date()
    let timer = Timer(timeInterval: intervalMs / 1000.0, repeats: true) { _ in
        print(line())
        fflush(stdout)
        samples += 1
        if Date().timeIntervalSince(started) >= durationS {
            FileHandle.standardError.write("focus: \(samples) samples\n".data(using: .utf8)!)
            exit(0)
        }
    }
    RunLoop.main.add(timer, forMode: .common)
    print(line())
    fflush(stdout)
    RunLoop.main.run()
    ProcessInfo.processInfo.endActivity(activity)

default:
    FileHandle.standardError.write("usage: focus [now|watch|activate <pid>]\n".data(using: .utf8)!)
    exit(2)
}
