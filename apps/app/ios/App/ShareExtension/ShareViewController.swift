/**
 * ShareExtension — puts "Tentacle" in the iOS share sheet's TOP app row (next to
 * AirDrop / Messages / GoodNotes / Gmail) for PDFs. Document-type registration
 * (the App target's Info.plist CFBundleDocumentTypes) only reaches the lower
 * "Copy to Tentacle" actions list; the top row is share extensions ONLY, which is
 * the whole reason this target exists.
 *
 * It draws no UI of its own: on appear it copies the shared PDF into the App Group
 * container (the one shared surface a sandboxed extension and the main app both
 * reach — already enabled for the home-screen widget, see WidgetBridgePlugin) and
 * finishes. The main app drains that container on launch / resume via
 * SharedImportPlugin and imports the PDF into the Library (state/useSharedImport).
 *
 * WHY save-then-drain instead of launching the app directly: a share extension
 * cannot reliably open its host app on modern iOS (there is no UIApplication in an
 * extension's responder chain). openHost() below is a best-effort nudge that is a
 * no-op on most builds — correctness rests entirely on the container handoff, so
 * the share is never lost even when the app does not pop straight to the front.
 */
import UIKit
import UniformTypeIdentifiers

class ShareViewController: UIViewController {
    // Must match the App target's entitlement + WidgetBridgePlugin + SharedImportPlugin.
    private static let appGroupId = "group.com.tentacle.app"
    private static let sharedDir = "SharedImports"
    private static let hostURLScheme = "tentacle-share"
    /// The largest PDF the share sheet will accept. The main app drains the container on
    /// its next launch and imports whatever is there — a 2 GB scan shared in by mistake
    /// would be copied, then read into the WebView, then crash the app on every launch
    /// until someone found the file. Real scores are tens of MB at most; 200 MB is far
    /// past any of them (the reader path also caps what it will keep).
    private static let maxPdfBytes: UInt64 = 200 * 1024 * 1024

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear // we never draw — process and dismiss
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        handleShare()
    }

    private func handleShare() {
        let pdfType = UTType.pdf.identifier
        guard
            let item = extensionContext?.inputItems.first as? NSExtensionItem,
            let provider = item.attachments?.first(where: {
                $0.hasItemConformingToTypeIdentifier(pdfType)
            })
        else { return finish() }

        provider.loadFileRepresentation(forTypeIdentifier: pdfType) { [weak self] url, _ in
            guard let self else { return }
            // Refuse an oversize file BEFORE copying it: the copy is the first of three
            // places it would otherwise land (container, then Inbox, then the WebView).
            if let url, Self.fileSize(url) > Self.maxPdfBytes {
                DispatchQueue.main.async { self.tooLarge() }
                return
            }
            // The temp URL is valid only inside this closure, so copy synchronously here.
            let saved = url.map { self.copyIntoGroup($0) } ?? false
            DispatchQueue.main.async {
                if saved { self.openHost() }
                self.finish()
            }
        }
    }

    private static func fileSize(_ url: URL) -> UInt64 {
        let attrs = try? FileManager.default.attributesOfItem(atPath: url.path)
        return (attrs?[.size] as? NSNumber)?.uint64Value ?? 0
    }

    /// The one thing this extension ever draws: why the share did nothing. Silence here
    /// would read as "Tentacle is broken" — the file simply never appears in the Library.
    private func tooLarge() {
        let mb = Self.maxPdfBytes / (1024 * 1024)
        let alert = UIAlertController(
            title: "That PDF is too large",
            message: "Tentacle can take PDFs up to \(mb) MB. Try a smaller scan.",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in self.finish() })
        present(alert, animated: true)
    }

    /// Copy the shared PDF into the App Group container, where the main app can read
    /// it across the sandbox boundary. Returns whether it landed.
    private func copyIntoGroup(_ src: URL) -> Bool {
        let fm = FileManager.default
        guard let container = fm.containerURL(forSecurityApplicationGroupIdentifier: Self.appGroupId)
        else { return false }
        let dir = container.appendingPathComponent(Self.sharedDir, isDirectory: true)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        // Keep the human name (the Library titles the import from it) but prefix a
        // UUID so two shares named "Sonata.pdf" cannot collide in the container. The
        // main app strips this prefix back off (SharedImportPlugin).
        let name = src.lastPathComponent.isEmpty ? "shared.pdf" : src.lastPathComponent
        let dest = dir.appendingPathComponent("\(UUID().uuidString)__\(name)")
        do {
            try fm.copyItem(at: src, to: dest)
            return true
        } catch {
            return false
        }
    }

    /// Best-effort: try to bring the main app forward so the import happens now
    /// instead of on its next open. Often a no-op from a share extension (see the
    /// file header) — the container handoff is what actually delivers the file.
    private func openHost() {
        guard let url = URL(string: "\(Self.hostURLScheme)://import") else { return }
        var responder: UIResponder? = self
        while let r = responder {
            if let app = r as? UIApplication {
                app.open(url, options: [:], completionHandler: nil)
                return
            }
            responder = r.next
        }
    }

    private func finish() {
        extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
    }
}
