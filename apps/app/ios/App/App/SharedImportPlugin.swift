/**
 * SharedImport — drains PDFs the ShareExtension dropped into the App Group container.
 *
 * A share extension runs in its own sandbox and cannot write into ours, so it leaves
 * the shared PDF in the group container (group.com.tentacle.app, already used by the
 * widget). This plugin copies each file OUT of that container and into the app's own
 * Documents/Inbox — the exact place the existing shared-file import path already reads
 * from (state/useSharedImport → Filesystem.readFile) — then returns the file:// URLs so
 * the JS can route each through the Library capture pipeline. Registered in
 * TentacleViewController.capacitorDidLoad(); called on launch and on resume.
 */
import Capacitor
import Foundation

@objc(SharedImportPlugin)
public class SharedImportPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SharedImportPlugin"
    public let jsName = "SharedImport"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "consume", returnType: CAPPluginReturnPromise),
    ]

    static let appGroupId = "group.com.tentacle.app"
    static let sharedDir = "SharedImports"

    /// Move every shared file from the group container into our Inbox and return their
    /// file:// URLs. Always resolves (never rejects): "nothing shared" is the common
    /// case and must look like an empty list, not an error the JS has to swallow.
    @objc func consume(_ call: CAPPluginCall) {
        let fm = FileManager.default
        guard
            let container = fm.containerURL(forSecurityApplicationGroupIdentifier: Self.appGroupId)
        else {
            call.resolve(["files": []])
            return
        }
        let dir = container.appendingPathComponent(Self.sharedDir, isDirectory: true)
        let entries = (try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []

        let inbox = fm.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Inbox", isDirectory: true)
        try? fm.createDirectory(at: inbox, withIntermediateDirectories: true)

        var out: [String] = []
        for src in entries {
            // Strip the extension's collision-avoidance UUID prefix so the Library
            // titles the import from the human filename ("<uuid>__Sonata.pdf" → "Sonata").
            let raw = src.lastPathComponent
            let name = raw.range(of: "__").map { String(raw[$0.upperBound...]) } ?? raw
            let dest = uniqueDestination(in: inbox, name: name, fm: fm)
            do {
                try fm.copyItem(at: src, to: dest)
                out.append(dest.absoluteString)
                // Imported once: drop the container copy so it never re-imports. If the
                // copy above threw we leave it in place to retry on the next consume().
                try? fm.removeItem(at: src)
            } catch {
                continue
            }
        }
        call.resolve(["files": out])
    }

    /// Inbox may already hold a file of this name (a previous share, or a "Copy to
    /// Tentacle" that has not been consumed yet) — never clobber it; suffix instead.
    private func uniqueDestination(in dir: URL, name: String, fm: FileManager) -> URL {
        let safe = name.isEmpty ? "shared.pdf" : name
        var dest = dir.appendingPathComponent(safe)
        guard fm.fileExists(atPath: dest.path) else { return dest }
        let base = (safe as NSString).deletingPathExtension
        let ext = (safe as NSString).pathExtension
        var n = 1
        repeat {
            let candidate = ext.isEmpty ? "\(base)-\(n)" : "\(base)-\(n).\(ext)"
            dest = dir.appendingPathComponent(candidate)
            n += 1
        } while fm.fileExists(atPath: dest.path)
        return dest
    }
}
