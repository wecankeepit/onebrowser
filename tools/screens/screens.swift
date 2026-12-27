/*
 * Where the displays are.
 *
 * Parking a window on "the second display" needs to know where that display
 * is in the virtual desktop, and CDP has no idea: `Browser.setWindowBounds`
 * takes absolute coordinates and asks no questions. AppKit knows, so this
 * prints what it knows as JSON and exits.
 *
 * Coordinates are converted to the top-left origin Chrome uses. AppKit puts
 * the origin at the bottom-left of the main display with y increasing upward;
 * getting that wrong parks the windows off the bottom of the screen, which
 * looks exactly like the parking not working at all.
 */
import AppKit
import Foundation

let screens = NSScreen.screens
// The main screen's height is the reference for the flip, because AppKit's
// global origin sits at its bottom-left corner.
let mainHeight = NSScreen.screens.first?.frame.height ?? 0

var out: [[String: Any]] = []
for (i, s) in screens.enumerated() {
    let f = s.frame
    out.append([
        "index": i,
        "left": Int(f.origin.x),
        // flip: AppKit y is the distance from the main screen's bottom edge to
        // this screen's bottom edge; Chrome wants the distance from the main
        // screen's top edge to this screen's top edge.
        "top": Int(mainHeight - f.origin.y - f.height),
        "width": Int(f.width),
        "height": Int(f.height),
        "isMain": s == NSScreen.main,
    ])
}
let data = try JSONSerialization.data(withJSONObject: out, options: [.prettyPrinted])
print(String(data: data, encoding: .utf8)!)
