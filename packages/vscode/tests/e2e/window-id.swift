// Prints the id of the first on-screen window whose title contains the argument (for screencapture -l). macOS only.
import CoreGraphics
import Foundation
let wanted = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : ""
let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
for window in windows {
    let name = window[kCGWindowName as String] as? String ?? ""
    if name.contains(wanted), let id = window[kCGWindowNumber as String] as? Int { print(id); exit(0) }
}
exit(1)
