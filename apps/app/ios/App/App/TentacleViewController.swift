/**
 * App-local Capacitor plugins are registered here (the documented pattern:
 * subclass CAPBridgeViewController, set it as the storyboard's custom class,
 * register instances in capacitorDidLoad).
 */
import AudioToolbox
import AutomaticAssessmentConfiguration
import AVFoundation
import Capacitor
import FamilyControls
import ManagedSettings
import PDFKit
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import VisionKit
import WebKit

class TentacleViewController: CAPBridgeViewController {
    // KVO tokens for the overscroll guards below; live as long as the controller.
    private var contentOffsetObservation: NSKeyValueObservation?
    private var themeColorObservation: NSKeyValueObservation?

    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(WidgetBridgePlugin())
        bridge?.registerPluginInstance(SilentModePlugin())
        bridge?.registerPluginInstance(AudioRoutePlugin())
        bridge?.registerPluginInstance(AudioSessionPlugin())
        bridge?.registerPluginInstance(PracticeLockPlugin())
        bridge?.registerPluginInstance(AudioExtractPlugin())
        bridge?.registerPluginInstance(ImslpCapturePlugin())
        bridge?.registerPluginInstance(PencilInteractionPlugin())
        bridge?.registerPluginInstance(SharedImportPlugin())
        bridge?.registerPluginInstance(DocScanPlugin())
        bridge?.registerPluginInstance(AppShieldPlugin())
    }

    /**
     * Kill the white blank screen when the scroll indicator is dragged past the
     * page edges. Capacitor already sets scrollView.bounces = false, but iOS's
     * grab-the-scroll-indicator gesture (iOS 13+) rubber-bands past the document
     * anyway, exposing the native backing view (systemBackground — white) above
     * and below the page. Two guards:
     *
     *  1. Clamp contentOffset into the document's legal range, so the indicator
     *     drag pins at the edge instead of pulling the page off-screen.
     *  2. Paint the webview's under-page/backing colors with the page's
     *     <meta name="theme-color"> (state/useTheme keeps it in sync with the
     *     active theme), so anything that still peeks past an edge matches the
     *     app background instead of flashing white.
     */
    override open func viewDidLoad() {
        super.viewDidLoad()
        guard let webView else { return }

        contentOffsetObservation = webView.scrollView.observe(\.contentOffset) { scrollView, _ in
            let inset = scrollView.adjustedContentInset
            let minY = -inset.top
            let maxY = max(minY, scrollView.contentSize.height + inset.bottom - scrollView.bounds.height)
            let clampedY = min(max(scrollView.contentOffset.y, minY), maxY)
            // Re-setting an in-range offset re-fires this observer once with an
            // equal value, so the guard also terminates the recursion.
            if clampedY != scrollView.contentOffset.y {
                scrollView.contentOffset.y = clampedY
            }
        }

        if #available(iOS 15.0, *) {
            applyUnderPageColor()
            themeColorObservation = webView.observe(\.themeColor) { [weak self] _, _ in
                DispatchQueue.main.async { self?.applyUnderPageColor() }
            }
        }
    }

    // Orientation is governed by the Info.plist allow-list (portrait + landscape on iPhone;
    // all four on iPad) — the sheet-music reader turns into a two-page book spread in
    // landscape, and the rest of the app reflows fine sideways. We do NOT override
    // supportedInterfaceOrientations here: an override on the root view controller wins over
    // Info.plist, and this one used to pin the whole app to .portrait, so rotating the device
    // did nothing no matter what Info.plist said. Deleting it lets Info.plist govern (the
    // default UIViewController mask is intersected with it), which is the documented behaviour.

    @available(iOS 15.0, *)
    private func applyUnderPageColor() {
        guard let webView else { return }
        let bg = webView.themeColor ?? UIColor.systemBackground
        webView.backgroundColor = bg
        webView.scrollView.backgroundColor = bg
        webView.underPageBackgroundColor = bg
    }
}

/**
 * Detects whether the hardware ring/silent switch is set to silent — there is no
 * iOS API for it, so we use the well-worn timing trick: play a ~0.5 s SILENT
 * system sound and measure how long until its completion fires. System sounds
 * honour the switch, so when muted the call returns almost instantly, and when
 * the ringer is on it takes roughly the clip's real length. Used to show the
 * "you're on silent" reminder in the metronome only when it actually applies.
 * Defined here, in an already-compiled file, so it needs no Xcode/pbxproj change.
 */
@objc(SilentModePlugin)
public class SilentModePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SilentModePlugin"
    public let jsName = "SilentMode"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "check", returnType: CAPPluginReturnPromise),
    ]

    private var soundId: SystemSoundID = 0

    @objc func check(_ call: CAPPluginCall) {
        // The timing trick only means anything while we're frontmost: a system sound
        // played by a backgrounded app — or one whose session iOS deactivated while it
        // was away — completes instantly, which is indistinguishable from "on silent".
        // A false "silent" here is expensive: it latches audio/silentGate.ts to muted and
        // gags every sound in the app. So when we can't trust the reading, decline to make
        // one and report "not silent" — the worst case is a sound the user expected anyway.
        guard Thread.isMainThread else {
            DispatchQueue.main.async { self.check(call) }
            return
        }
        guard UIApplication.shared.applicationState == .active else {
            call.resolve(["silent": false])
            return
        }
        if soundId == 0 {
            guard let url = Self.silentSoundURL(),
                  AudioServicesCreateSystemSoundID(url as CFURL, &soundId) == kAudioServicesNoError
            else {
                soundId = 0
                call.resolve(["silent": false])
                return
            }
        }
        // Resolve exactly once, on the main thread (the completion fires on a
        // background queue, and resolving a Capacitor call off-main can be dropped).
        var done = false
        let finish: (Bool) -> Void = { silent in
            DispatchQueue.main.async {
                guard !done else { return }
                done = true
                call.resolve(["silent": silent])
            }
        }
        let started = CFAbsoluteTimeGetCurrent()
        AudioServicesPlaySystemSoundWithCompletion(soundId) {
            // Muted ⇒ completes in a small fraction of the ~0.5 s clip; ringer on
            // ⇒ takes roughly the full length. 0.1 s cleanly separates the two.
            finish(CFAbsoluteTimeGetCurrent() - started < 0.1)
        }
        // Never hang the JS promise if the completion somehow doesn't fire.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { finish(false) }
    }

    /// A ~0.5 s mono silent WAV written once to the temp dir (so no bundled asset
    /// / pbxproj entry is needed) for AudioServices to "play".
    private static func silentSoundURL() -> URL? {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("tentacle-silence.wav")
        if FileManager.default.fileExists(atPath: url.path) { return url }
        let sampleRate: UInt32 = 8000
        let numSamples: UInt32 = sampleRate / 2 // 0.5 s
        let dataSize = numSamples * 2
        var data = Data()
        func put32(_ v: UInt32) { var x = v.littleEndian; data.append(Data(bytes: &x, count: 4)) }
        func put16(_ v: UInt16) { var x = v.littleEndian; data.append(Data(bytes: &x, count: 2)) }
        data.append("RIFF".data(using: .ascii)!)
        put32(36 + dataSize)
        data.append("WAVE".data(using: .ascii)!)
        data.append("fmt ".data(using: .ascii)!)
        put32(16)
        put16(1) // PCM
        put16(1) // mono
        put32(sampleRate)
        put32(sampleRate * 2) // byte rate
        put16(2) // block align
        put16(16) // bits per sample
        data.append("data".data(using: .ascii)!)
        put32(dataSize)
        data.append(Data(count: Int(dataSize))) // silence
        do {
            try data.write(to: url)
            return url
        } catch {
            return nil
        }
    }
}

/**
 * Reads the live audio OUTPUT route so the melody-guide headphone gate can be
 * authoritative on device. WKWebView's `enumerateDevices()` can't see the real
 * iOS output, so the web heuristic (live/headphones.ts) otherwise leans on an
 * honor-system "I'm using headphones" checkbox — a user on the loudspeaker can
 * tick it, the guide then bleeds into the mic and grades every note green.
 * `AVAudioSession.currentRoute` knows for certain, so we expose it to veto that.
 * Lives in this already-compiled file, so it needs no Xcode/pbxproj change.
 */
@objc(AudioRoutePlugin)
public class AudioRoutePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AudioRoutePlugin"
    public let jsName = "AudioRoute"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "check", returnType: CAPPluginReturnPromise),
    ]

    @objc func check(_ call: CAPPluginCall) {
        let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
        // Mic bleed happens only when audio plays out of the phone's own
        // loudspeaker (or the earpiece, which AppDelegate redirects to the
        // speaker). Any other route — wired/Bluetooth/USB headphones, AirPlay —
        // keeps the guide out of the mic. Treat an empty/unknown route as the
        // speaker (conservative: a missing answer must not unlock the guide).
        let onDevice: Set<AVAudioSession.Port> = [.builtInSpeaker, .builtInReceiver]
        let external = !outputs.isEmpty && !outputs.contains { onDevice.contains($0.portType) }
        call.resolve([
            "external": external,
            "port": outputs.first?.portType.rawValue ?? "unknown",
            "name": outputs.first?.portName ?? "",
        ])
    }
}

/**
 * Lets the (mic-free) metronome screen make its audio obey the hardware ring/silent
 * switch. The app runs `.playAndRecord` globally (AppDelegate) so the tuner mic and
 * playback coexist — but that category plays THROUGH the silent switch, so a
 * standalone metronome clicks even when the phone is set to silent. While that
 * screen is open the WebView drops the session to `.ambient`, which iOS silences
 * natively on the silent switch AND at zero volume (no detection needed — the OS
 * does the muting), then restores `.playAndRecord` on the way out so recording works
 * everywhere else. Lives in this already-compiled file, so it needs no Xcode/pbxproj
 * change.
 */
@objc(AudioSessionPlugin)
public class AudioSessionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AudioSessionPlugin"
    public let jsName = "AudioSession"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "respectSilentSwitch", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restore", returnType: CAPPluginReturnPromise),
    ]

    /// `.ambient` is silenced by the hardware silent switch and at zero volume, and
    /// mixes with other audio (a backing track keeps playing). It cannot record: the
    /// metronome screen holds no mic of its own, and the JS side only asks for this
    /// outside a Studio session — inside one the loudness monitor is capturing on
    /// that screen, and `.ambient` laid over its capture would leave it hearing
    /// silence (metronome/audioSession.ts). The category is changed in place on the
    /// already-active session, so the WebView's running AudioContext isn't
    /// interrupted — the next click simply obeys the switch.
    @objc func respectSilentSwitch(_ call: CAPPluginCall) {
        do {
            try AVAudioSession.sharedInstance().setCategory(.ambient, mode: .default)
            call.resolve()
        } catch {
            call.reject("Could not set ambient audio session: \(error.localizedDescription)")
        }
    }

    /// Restore the app-wide record-capable session (mirrors AppDelegate.configureAudioSession)
    /// so the tuner, grading and Bluetooth hi-fi work again after leaving the metronome.
    /// Re-assert the speaker so output-only playback isn't stranded on the earpiece.
    @objc func restore(_ call: CAPPluginCall) {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: .default,
                                    options: [.defaultToSpeaker, .allowBluetoothA2DP])
            if session.currentRoute.outputs.contains(where: { $0.portType == .builtInReceiver }) {
                try? session.overrideOutputAudioPort(.speaker)
            }
            call.resolve()
        } catch {
            call.reject("Could not restore audio session: \(error.localizedDescription)")
        }
    }
}

/**
 * Locks the phone to Tentacle during a "locked" practice session, so the player
 * can't wander off mid-practice. Two mechanisms, tried in order by the JS layer:
 *
 *  1. Assessment Mode (`AEAssessmentSession`) — the Desmos Test Mode approach: a
 *     system consent prompt locks an ordinary, unsupervised device into the app.
 *     Requires the `com.apple.developer.automatic-assessment-configuration`
 *     entitlement (Apple-granted, education-focused). Until that's provisioned,
 *     `begin()` fails gracefully via the delegate and the JS side falls back.
 *  2. Guided Access / Autonomous Single App Mode (`requestGuidedAccessSession`)
 *     — automatic only on a supervised/MDM device; otherwise the user triple-clicks
 *     to start Guided Access, which we detect via the status notification.
 *
 * Lives in this already-compiled file, so the code needs no Xcode/pbxproj change;
 * the entitlement (once granted) is the only project-level step.
 */
@objc(PracticeLockPlugin)
public class PracticeLockPlugin: CAPPlugin, CAPBridgedPlugin, AEAssessmentSessionDelegate {
    public let identifier = "PracticeLockPlugin"
    public let jsName = "PracticeLock"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "beginAssessment", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "endAssessment", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestGuidedAccess", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isLocked", returnType: CAPPluginReturnPromise),
    ]

    private var session: AEAssessmentSession?
    private var beginCall: CAPPluginCall?

    override public func load() {
        // Push lock on/off changes to JS so it can confirm the lock (or drop its
        // "triple-click to lock" prompt) the moment Guided Access engages.
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(lockStatusChanged),
            name: UIAccessibility.guidedAccessStatusDidChangeNotification,
            object: nil
        )
    }

    @objc private func lockStatusChanged() {
        notifyListeners("lockChanged", data: ["locked": UIAccessibility.isGuidedAccessEnabled])
    }

    /// Enter Assessment Mode (single-app lock with a system consent prompt).
    /// Resolves once the session actually begins, or `success:false` via the
    /// delegate when the entitlement isn't provisioned — the JS layer then falls
    /// back to Guided Access.
    @objc func beginAssessment(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.session != nil {
                call.resolve(["success": true])
                return
            }
            let config = AEAssessmentConfiguration()
            let session = AEAssessmentSession(configuration: config)
            session.delegate = self
            self.session = session
            call.keepAlive = true
            self.beginCall = call
            session.begin()
        }
    }

    @objc func endAssessment(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.session?.end()
            self.session = nil
            call.resolve()
        }
    }

    /// Whether THIS app started the autonomous single-app session that is running.
    /// Persisted, so a relaunch mid-lock can still end what it began — and consulted
    /// before any "unlock": the web layer can ask to lift a lock, but only one the app
    /// itself put on. A session begun by MDM or by a teacher is not ours to end, and a
    /// bare `enabled:false` from a compromised page must not be able to end it either.
    private static let ownsAutonomousSessionKey = "tentacle.practiceLock.ownsAutonomousSession"

    /// Autonomous Single App Mode — automatic on supervised devices only.
    @objc func requestGuidedAccess(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        DispatchQueue.main.async {
            let defaults = UserDefaults.standard
            if !enabled && !defaults.bool(forKey: Self.ownsAutonomousSessionKey) {
                // Nothing of ours to end — same answer the system gives when no app-started
                // session exists, so the JS fallback chain is unchanged.
                call.resolve(["success": false])
                return
            }
            UIAccessibility.requestGuidedAccessSession(enabled: enabled) { success in
                if enabled {
                    if success { defaults.set(true, forKey: Self.ownsAutonomousSessionKey) }
                } else {
                    // Ended, or already gone: either way there is no session of ours left.
                    defaults.set(false, forKey: Self.ownsAutonomousSessionKey)
                }
                call.resolve(["success": success])
            }
        }
    }

    /// True whenever the device is locked to us (Guided Access OR assessment mode).
    @objc func isLocked(_ call: CAPPluginCall) {
        call.resolve(["locked": UIAccessibility.isGuidedAccessEnabled])
    }

    // MARK: - AEAssessmentSessionDelegate

    public func assessmentSessionDidBegin(_ session: AEAssessmentSession) {
        beginCall?.resolve(["success": true])
        beginCall = nil
        notifyListeners("lockChanged", data: ["locked": true])
    }

    public func assessmentSession(_ session: AEAssessmentSession, failedToBeginWithError error: Error) {
        self.session = nil
        beginCall?.resolve(["success": false, "error": error.localizedDescription])
        beginCall = nil
    }

    public func assessmentSessionDidEnd(_ session: AEAssessmentSession) {
        self.session = nil
        notifyListeners("lockChanged", data: ["locked": UIAccessibility.isGuidedAccessEnabled])
    }

    public func assessmentSession(_ session: AEAssessmentSession, wasInterruptedWithError error: Error) {
        self.session = nil
        notifyListeners("lockChanged", data: ["locked": UIAccessibility.isGuidedAccessEnabled])
    }
}

/**
 * Picks a lesson video from Photos and extracts JUST its audio track to a small
 * .m4a, so the web layer never touches the multi-GB video (the lesson upload is
 * capped at 80 MB server-side and Cloudflare hard-resets bodies over 100 MB —
 * see src/api/lessons.ts). PHPicker runs out-of-process, so no photo-library
 * permission or Info.plist string is needed; `.current` representation hands
 * over the original file without a transcode. The audio is re-encoded to MONO
 * 64 kbps AAC (~28 MB/hour, so even a ~3-hour lesson fits the cap) rather than
 * the AppleM4A preset, whose ~stereo-128kbps output blew the 80 MB limit past
 * ~75 minutes. `extract` runs the same pipeline on a file already on disk (a
 * video shared into the app). Progress streams to JS as "loading" (copying out
 * of Photos) then "extracting", both 0–100. Lives in this already-compiled
 * file, so it needs no Xcode/pbxproj change.
 */
@objc(AudioExtractPlugin)
public class AudioExtractPlugin: CAPPlugin, CAPBridgedPlugin, PHPickerViewControllerDelegate {
    public let identifier = "AudioExtractPlugin"
    public let jsName = "AudioExtract"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "pickAndExtract", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "extract", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cleanup", returnType: CAPPluginReturnPromise),
    ]

    private var pendingCall: CAPPluginCall?
    private var progressTimer: Timer?
    /// Seconds of audio written so far — read by the progress timer on main,
    /// pushed from the extraction queue via main.async so there's no data race.
    private var extractedSeconds: Double = 0

    @objc func pickAndExtract(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.pendingCall == nil else {
                call.reject("a video import is already in progress")
                return
            }
            guard let presenter = self.bridge?.viewController else {
                call.reject("no view controller to present the picker from")
                return
            }
            var config = PHPickerConfiguration()
            config.filter = .videos
            config.selectionLimit = 1
            // Hand over the file as-is (no HEVC→H.264 transcode — we only want
            // the audio track, which AVAssetExportSession reads from any codec).
            config.preferredAssetRepresentationMode = .current
            let picker = PHPickerViewController(configuration: config)
            picker.delegate = self
            call.keepAlive = true
            self.pendingCall = call
            presenter.present(picker, animated: true)
        }
    }

    /// A path as the web layer sends it — a file:// URL or a bare path.
    private static func fileURL(from raw: String) -> URL {
        raw.hasPrefix("file://") ? (URL(string: raw) ?? URL(fileURLWithPath: raw)) : URL(fileURLWithPath: raw)
    }

    /// Is `url` under one of `roots`? Both sides are resolved through symlinks first, so a
    /// link planted under an allowed root cannot point the check somewhere else.
    private static func isUnder(_ url: URL, roots: [URL]) -> Bool {
        let path = url.standardizedFileURL.resolvingSymlinksInPath().path
        return roots.contains { root in
            path.hasPrefix(root.standardizedFileURL.resolvingSymlinksInPath().path + "/")
        }
    }

    /// Where an `extract` input may live: the share Inbox (a "Copy to Tentacle" video) or
    /// tmp. The web layer names the file and the file is DELETED once extraction ends, so
    /// a path anywhere else — a pinned score under Documents, the WebView's own storage —
    /// would turn a compromised page into a delete-anything primitive.
    private static func isConsumableInput(_ url: URL) -> Bool {
        let fm = FileManager.default
        var roots = [fm.temporaryDirectory]
        if let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first {
            roots.append(docs.appendingPathComponent("Inbox", isDirectory: true))
        }
        return url.isFileURL && isUnder(url, roots: roots)
    }

    /// Only what this plugin wrote: a `lesson-audio-*.m4a` in tmp. `cleanup` takes its
    /// path from the web layer, so it is confined to those rather than to anything the
    /// app can reach.
    private static func isExtractedOutput(_ url: URL) -> Bool {
        let resolved = url.standardizedFileURL.resolvingSymlinksInPath()
        return isUnder(url, roots: [FileManager.default.temporaryDirectory])
            && resolved.lastPathComponent.hasPrefix("lesson-audio-")
            && resolved.pathExtension == "m4a"
    }

    /// Same extraction pipeline for a video file already on disk — a video the
    /// user shared into the app ("Copy to Tentacle" → Documents/Inbox). The
    /// input file is consumed (deleted) once extraction ends either way.
    @objc func extract(_ call: CAPPluginCall) {
        guard let raw = call.getString("path"), !raw.isEmpty else {
            call.reject("path is required")
            return
        }
        let url = Self.fileURL(from: raw)
        guard Self.isConsumableInput(url) else {
            call.reject("that file isn't one the app can consume")
            return
        }
        DispatchQueue.main.async {
            guard self.pendingCall == nil else {
                call.reject("a video import is already in progress")
                return
            }
            guard FileManager.default.fileExists(atPath: url.path) else {
                call.reject("no file at that path")
                return
            }
            call.keepAlive = true
            self.pendingCall = call
            self.extractAudio(from: url, call: call)
        }
    }

    public func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let call = pendingCall else { return }
        guard let provider = results.first?.itemProvider else {
            finish(call) { $0.resolve(["cancelled": true]) }
            return
        }
        // Photos hands us a temp URL that dies when this closure returns, so the
        // file must be copied out synchronously inside it. For a long lesson the
        // copy itself takes a while — surface its real progress.
        let load = provider.loadFileRepresentation(forTypeIdentifier: UTType.movie.identifier) { url, error in
            self.stopProgress()
            guard let url else {
                self.finish(call) {
                    $0.reject("couldn't read that video: \(error?.localizedDescription ?? "unknown error")")
                }
                return
            }
            let ext = url.pathExtension.isEmpty ? "mov" : url.pathExtension
            let copy = FileManager.default.temporaryDirectory
                .appendingPathComponent("lesson-video-\(UUID().uuidString).\(ext)")
            do {
                try FileManager.default.copyItem(at: url, to: copy)
            } catch {
                self.finish(call) { $0.reject("couldn't copy the video: \(error.localizedDescription)") }
                return
            }
            self.extractAudio(from: copy, call: call)
        }
        startProgress { ("loading", Int(load.fractionCompleted * 100)) }
    }

    /// Decode the audio track to mono PCM and re-encode it as 64 kbps AAC.
    /// Reader/writer instead of AVAssetExportSession because the AppleM4A
    /// preset offers no bitrate control — its ~stereo-128kbps output exceeded
    /// the 80 MB upload cap for lessons longer than ~75 minutes.
    private func extractAudio(from videoURL: URL, call: CAPPluginCall) {
        let asset = AVURLAsset(url: videoURL)
        let fail: (String) -> Void = { message in
            try? FileManager.default.removeItem(at: videoURL)
            self.finish(call) { $0.reject(message) }
        }
        Task {
            let tracks = (try? await asset.load(.tracks)) ?? []
            guard let audioTrack = tracks.first(where: { $0.mediaType == .audio }) else {
                fail("that video has no audio track")
                return
            }
            let durationS = (try? await asset.load(.duration)).map(CMTimeGetSeconds) ?? 0
            let out = FileManager.default.temporaryDirectory
                .appendingPathComponent("lesson-audio-\(UUID().uuidString).m4a")
            let reader: AVAssetReader
            let writer: AVAssetWriter
            do {
                reader = try AVAssetReader(asset: asset)
                writer = try AVAssetWriter(outputURL: out, fileType: .m4a)
            } catch {
                fail("audio extraction failed: \(error.localizedDescription)")
                return
            }
            // Downmix + resample at the reader so the encoder sees exactly the
            // format it's configured for.
            let readerOutput = AVAssetReaderTrackOutput(track: audioTrack, outputSettings: [
                AVFormatIDKey: kAudioFormatLinearPCM,
                AVSampleRateKey: 44_100,
                AVNumberOfChannelsKey: 1,
                AVLinearPCMBitDepthKey: 16,
                AVLinearPCMIsFloatKey: false,
                AVLinearPCMIsNonInterleaved: false,
            ])
            readerOutput.alwaysCopiesSampleData = false
            let writerInput = AVAssetWriterInput(mediaType: .audio, outputSettings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: 44_100,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: 64_000,
            ])
            writerInput.expectsMediaDataInRealTime = false
            guard reader.canAdd(readerOutput), writer.canAdd(writerInput) else {
                fail("audio extraction isn't available for this video")
                return
            }
            reader.add(readerOutput)
            writer.add(writerInput)
            guard writer.startWriting(), reader.startReading() else {
                fail("audio extraction failed: \((writer.error ?? reader.error)?.localizedDescription ?? "unknown error")")
                return
            }
            writer.startSession(atSourceTime: .zero)
            DispatchQueue.main.async { self.extractedSeconds = 0 }
            self.startProgress {
                let pct = durationS > 0 ? Int(min(99, self.extractedSeconds / durationS * 100)) : 0
                return ("extracting", pct)
            }
            let queue = DispatchQueue(label: "tentacle.audio-extract")
            writerInput.requestMediaDataWhenReady(on: queue) {
                while writerInput.isReadyForMoreMediaData {
                    guard let sample = readerOutput.copyNextSampleBuffer() else {
                        writerInput.markAsFinished()
                        writer.finishWriting {
                            try? FileManager.default.removeItem(at: videoURL)
                            guard writer.status == .completed, reader.status == .completed else {
                                let why = (writer.error ?? reader.error)?.localizedDescription ?? "unknown error"
                                self.finish(call) { $0.reject("audio extraction failed: \(why)") }
                                return
                            }
                            let attrs = try? FileManager.default.attributesOfItem(atPath: out.path)
                            let size = (attrs?[.size] as? NSNumber)?.intValue ?? 0
                            self.finish(call) {
                                $0.resolve(["path": out.path, "size": size, "durationS": durationS])
                            }
                        }
                        return
                    }
                    let pts = CMSampleBufferGetPresentationTimeStamp(sample)
                    let seconds = CMTimeGetSeconds(pts)
                    if seconds.isFinite {
                        DispatchQueue.main.async { self.extractedSeconds = seconds }
                    }
                    writerInput.append(sample)
                }
            }
        }
    }

    /** Delete the extracted .m4a once the web layer is done with it — and only one of
     *  those (see `isExtractedOutput`); any other path is ignored, not deleted. */
    @objc func cleanup(_ call: CAPPluginCall) {
        if let path = call.getString("path") {
            let url = Self.fileURL(from: path)
            if Self.isExtractedOutput(url) {
                try? FileManager.default.removeItem(at: url)
            }
        }
        call.resolve()
    }

    /// Emit "progress" events (~4/s) from whatever phase is running. One timer
    /// at a time; reading via a closure keeps it generic across phases.
    private func startProgress(_ read: @escaping () -> (String, Int)) {
        DispatchQueue.main.async {
            self.progressTimer?.invalidate()
            self.progressTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
                guard let self else { return }
                let (stage, pct) = read()
                self.notifyListeners("progress", data: ["stage": stage, "progress": pct])
            }
        }
    }

    private func stopProgress() {
        DispatchQueue.main.async {
            self.progressTimer?.invalidate()
            self.progressTimer = nil
        }
    }

    /// Resolve/reject exactly once, on the main thread, releasing the pending
    /// slot. Also kills the progress timer so no terminal path can leak one.
    private func finish(_ call: CAPPluginCall, _ complete: @escaping (CAPPluginCall) -> Void) {
        DispatchQueue.main.async {
            self.progressTimer?.invalidate()
            self.progressTimer = nil
            guard self.pendingCall === call else { return }
            self.pendingCall = nil
            complete(call)
        }
    }
}

/**
 * Presents IMSLP's own page in a native WKWebView so a player can pull a public-domain
 * scan straight into Tentacle. The web layer already frames IMSLP in a sandboxed
 * <iframe> (library/ExternalScoreView.tsx) that can VIEW but never CAPTURE a download —
 * a cross-origin sandboxed frame's download is invisible to JS. A native WKWebView is
 * the WKDownloadDelegate, so it CAN catch the file the user starts and hand it to the
 * app with no local round-trip ("Save to Tentacle"), or to the system share sheet
 * ("Save to Files").
 *
 * Compliant, not scraping: the user themselves clears IMSLP's disclaimer/timer and taps
 * IMSLP's own download link inside the webview; we merely receive the resulting
 * user-initiated download, exactly like Safari's "save to app". We never fetch the
 * direct file URL or bypass the gate. Lives in this already-compiled file, so it needs
 * no Xcode/pbxproj change. iOS floor is 15 (WKDownload is 14.5+), so no availability guard.
 */
@objc(ImslpCapturePlugin)
public class ImslpCapturePlugin: CAPPlugin, CAPBridgedPlugin, WKNavigationDelegate, WKDownloadDelegate, WKUIDelegate {
    public let identifier = "ImslpCapturePlugin"
    public let jsName = "ImslpCapture"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "present", returnType: CAPPluginReturnPromise),
    ]

    private var pendingCall: CAPPluginCall?      // single-slot, like AudioExtractPlugin
    private weak var webVC: UIViewController?     // retained by the presentation while up
    private weak var captureWeb: WKWebView?      // the IMSLP webview (for the Save button)
    private weak var hintLabel: UILabel?         // top-bar status ("Loading…" / host / error)
    private weak var saveBtn: UIButton?          // hidden until an actual score is on screen
    /// Whether what's currently loaded is a saveable score rather than one of IMSLP's
    /// browse/disclaimer pages. Set from the navigation RESPONSE (the only place the
    /// content type is known) and applied when the load finishes.
    private var scoreOnScreen = false
    /// Set when a navigation is handed to WKDownload, so the -999 "cancelled" that follows
    /// is read as "the download took it" rather than as a failure worth reporting.
    private var expectingDownload = false
    private var downloadURL: URL?
    private var downloadName = "score.pdf"
    /// Percentage under the top bar. A 65-page IMSLP scan is tens of MB off a slow host, so
    /// the difference between "working" and "hung" is a number that moves — without one, the
    /// only honest reading of a long wait is that the app is broken.
    private weak var progressView: UIProgressView?
    private var pageProgressObs: NSKeyValueObservation?
    private var downloadProgressObs: NSKeyValueObservation?
    /// The preview shown after a download (PDFKit, over the webview) — kept so Save can be
    /// presented from the TOP of the stack rather than from a controller that's covered.
    private weak var previewVC: UIViewController?
    /// Set when a navigation was refused for leaving IMSLP, so the failure callback that
    /// follows says so instead of "Couldn't load".
    private var refusedOffsite = false

    /// Hosts this webview may navigate to or download from: IMSLP itself and the mirrors
    /// its downloads redirect to. The start URL comes from the web layer and every link on
    /// a page can send the view anywhere, so without this a compromised page could point a
    /// native, cookie-bearing, auto-downloading WKWebView at any site. Main-frame
    /// navigations, redirects and downloads are gated; a subframe may render (IMSLP's own
    /// embeds) but never download; page subresources are not navigations and are untouched.
    private static let allowedHostSuffixes = [
        "imslp.org", "imslp.eu", "imslp.info", "imslp.net", "imslp.ca",
        "petruccimusiclibrary.ca", "petruccimusiclibrary.org",
        "petruccilibrary.ca", "petruccilibrary.org",
    ]

    static func isAllowed(_ url: URL?) -> Bool {
        guard let url, url.scheme?.lowercased() == "https", let host = url.host?.lowercased() else {
            return false
        }
        return allowedHostSuffixes.contains { host == $0 || host.hasSuffix("." + $0) }
    }

    /// Present IMSLP's page. Resolves once with { status }: "saved" (carries base64 +
    /// filename), "files" (handed to the share sheet), or "cancelled" (closed).
    @objc func present(_ call: CAPPluginCall) {
        guard let urlStr = call.getString("url"), let url = URL(string: urlStr) else {
            call.reject("a url is required")
            return
        }
        guard Self.isAllowed(url) else {
            call.reject("only an https IMSLP page can be opened here")
            return
        }
        NSLog("[ImslpCapture] present url=%@", urlStr)
        DispatchQueue.main.async {
            guard self.pendingCall == nil else {
                NSLog("[ImslpCapture] rejected: already in progress")
                call.reject("a capture is already in progress")
                return
            }
            guard let presenter = self.bridge?.viewController else {
                NSLog("[ImslpCapture] rejected: no viewController")
                call.reject("no view controller to present from")
                return
            }
            call.keepAlive = true
            self.pendingCall = call

            let web = WKWebView(frame: .zero)
            web.navigationDelegate = self
            web.uiDelegate = self // follow IMSLP's target=_blank links in place (createWebViewWith)
            web.allowsBackForwardNavigationGestures = true
            self.captureWeb = web

            let vc = UIViewController()
            vc.view.backgroundColor = .systemBackground
            vc.modalPresentationStyle = .fullScreen

            let bar = UIView()
            bar.backgroundColor = .secondarySystemBackground
            let close = UIButton(type: .system)
            close.setTitle("✕", for: .normal)
            close.titleLabel?.font = .systemFont(ofSize: 18, weight: .semibold)
            close.addTarget(self, action: #selector(self.closeTapped), for: .touchUpInside)
            let save = UIButton(type: .system)
            save.setTitle("⬇ Save", for: .normal)
            save.titleLabel?.font = .systemFont(ofSize: 16, weight: .semibold)
            save.addTarget(self, action: #selector(self.saveTapped), for: .touchUpInside)
            // Nothing is saveable until the player has actually opened a score, so the
            // button stays hidden while they're still browsing IMSLP's pages — offering
            // "Save" on a search result or a disclaimer page just saves that page.
            save.isHidden = true
            self.saveBtn = save
            self.scoreOnScreen = false
            let hint = UILabel()
            hint.text = "Open a score — it downloads here"
            hint.font = .systemFont(ofSize: 12)
            hint.textColor = .secondaryLabel
            hint.textAlignment = .center
            self.hintLabel = hint

            let progress = UIProgressView(progressViewStyle: .bar)
            progress.isHidden = true
            self.progressView = progress

            for v in [bar, web, close, save, hint, progress] { v.translatesAutoresizingMaskIntoConstraints = false }
            vc.view.addSubview(web)
            vc.view.addSubview(bar)
            vc.view.addSubview(progress)
            bar.addSubview(close)
            bar.addSubview(save)
            bar.addSubview(hint)
            NSLayoutConstraint.activate([
                bar.topAnchor.constraint(equalTo: vc.view.safeAreaLayoutGuide.topAnchor),
                bar.leadingAnchor.constraint(equalTo: vc.view.leadingAnchor),
                bar.trailingAnchor.constraint(equalTo: vc.view.trailingAnchor),
                bar.heightAnchor.constraint(equalToConstant: 44),
                close.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 16),
                close.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
                save.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -16),
                save.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
                hint.centerXAnchor.constraint(equalTo: bar.centerXAnchor),
                hint.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
                hint.leadingAnchor.constraint(greaterThanOrEqualTo: close.trailingAnchor, constant: 8),
                hint.trailingAnchor.constraint(lessThanOrEqualTo: save.leadingAnchor, constant: -8),
                web.topAnchor.constraint(equalTo: bar.bottomAnchor),
                web.leadingAnchor.constraint(equalTo: vc.view.leadingAnchor),
                web.trailingAnchor.constraint(equalTo: vc.view.trailingAnchor),
                web.bottomAnchor.constraint(equalTo: vc.view.bottomAnchor),
                progress.topAnchor.constraint(equalTo: bar.bottomAnchor),
                progress.leadingAnchor.constraint(equalTo: vc.view.leadingAnchor),
                progress.trailingAnchor.constraint(equalTo: vc.view.trailingAnchor),
                progress.heightAnchor.constraint(equalToConstant: 2),
            ])

            // Page loads report their own progress; downloads report theirs separately (see
            // `download(_:decideDestinationUsing:)`). Both drive the same bar.
            self.pageProgressObs = web.observe(\.estimatedProgress, options: [.new]) { [weak self] w, _ in
                guard let self, self.downloadProgressObs == nil else { return } // a download owns the bar
                self.showProgress(w.estimatedProgress, w.isLoading, "Loading")
            }

            web.load(URLRequest(url: url))
            self.webVC = vc
            // Present from the TOP-MOST controller: if bridge.viewController already has
            // something presented over it, presenting from it is a silent no-op — which
            // looks exactly like "nothing opened, stuck on Opening…".
            var top: UIViewController = presenter
            while let above = top.presentedViewController { top = above }
            NSLog("[ImslpCapture] presenting over %@", String(describing: type(of: top)))
            top.present(vc, animated: true) {
                NSLog("[ImslpCapture] presented ✓")
            }
        }
    }

    // MARK: - Progress + presentation helpers

    /// Drive the thin bar under the top bar, and put the same number in words above it.
    /// `active` false parks the bar out of sight — one left at 100% reads as "still going".
    /// A fraction of 0 with no total (an indeterminate download) shows the word alone.
    private func showProgress(_ fraction: Double, _ active: Bool, _ verb: String) {
        guard let bar = progressView else { return }
        bar.isHidden = !active
        bar.setProgress(Float(fraction), animated: active)
        guard active else { return }
        hintLabel?.text = fraction > 0 ? "\(verb)… \(Int(fraction * 100))%" : "\(verb)…"
    }

    /// The bar's resting text: where you are, or what to do. Restores after anything that
    /// leaves a transient status behind.
    private func restHint() {
        progressView?.isHidden = true
        hintLabel?.text = captureWeb?.url?.host ?? "Open a score — it downloads here"
    }

    /// Anything modal must be presented from the TOP of the stack: presenting from a
    /// controller that already has something over it is a silent no-op — the same trap
    /// `present()` documents, and the reason a Save sheet could never appear over the preview.
    private func topVC() -> UIViewController? {
        guard var top: UIViewController = webVC else { return nil }
        while let above = top.presentedViewController { top = above }
        return top
    }

    @objc private func closeTapped() {
        finish(["status": "cancelled"])
    }

    /// Download whatever score is on screen right now → WKDownloadDelegate → preview + save.
    /// Only reachable for something the webview rendered inline; PDFs take the download path
    /// straight off their response (see `decidePolicyFor navigationResponse`).
    @objc private func saveTapped() {
        guard let web = captureWeb, let url = web.url else { return }
        hintLabel?.text = "Downloading…"
        web.startDownload(using: URLRequest(url: url)) { download in
            download.delegate = self
        }
    }

    // MARK: - WKNavigationDelegate — stay on IMSLP; turn a file response into a download

    public func webView(_ webView: WKWebView,
                        decidePolicyFor navigationAction: WKNavigationAction,
                        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        // Main-frame navigations — and server redirects, which come back through here —
        // stay on IMSLP; a link off-site is refused in place rather than followed. A new
        // window (targetFrame nil) counts as main-frame; `createWebViewWith` re-checks it.
        let mainFrame = navigationAction.targetFrame?.isMainFrame ?? true
        if mainFrame && !Self.isAllowed(navigationAction.request.url) {
            refusedOffsite = true
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    public func webView(_ webView: WKWebView,
                        decidePolicyFor navigationResponse: WKNavigationResponse,
                        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        // A score DOWNLOADS; only IMSLP's own browse/disclaimer/timer pages render, so the
        // user can drive them.
        //
        // PDFs used to be allowed to display inline, on the reasonable-sounding grounds that
        // seeing the score before saving it is the point. WKWebView's PDF viewer, though, has
        // to hold the WHOLE document before it draws page one — and a 65-page IMSLP scan is
        // tens of MB of JPEG2000. So the preview sat on "Loading…" for the entire fetch with
        // no progress, and often never arrived at all: the web content process gets memory-
        // killed part-way and the label simply never changes again. Worse, Save was hidden
        // until `didFinish`, so a preview that never finished took saving down with it — the
        // file was unreachable by any route.
        //
        // Downloading instead fixes all of it at once: WKDownload reports real byte progress,
        // the bytes land in a file rather than a render process that can be jetsammed, and
        // the preview afterwards is PDFKit reading that file — which pages lazily, so 65
        // pages open as fast as one. The download IS the save, so nothing is gated on a view.
        //
        // Main frame only: a PDF inside a subframe is part of a page, not a download.
        let mime = navigationResponse.response.mimeType ?? ""
        let isScore = mime == "application/pdf" || !navigationResponse.canShowMIMEType
        if navigationResponse.isForMainFrame {
            scoreOnScreen = isScore
            if isScore {
                // The navigation was already host-gated; the response's own URL is checked
                // again so a download can only ever come from IMSLP or one of its mirrors.
                guard Self.isAllowed(navigationResponse.response.url) else {
                    refusedOffsite = true
                    decisionHandler(.cancel)
                    return
                }
                expectingDownload = true
                decisionHandler(.download)
                return
            }
        }
        // A subframe may render, never download: a file inside an embed is part of the
        // page, and a download nobody tapped is not one the user asked for.
        decisionHandler(navigationResponse.canShowMIMEType ? .allow : .cancel)
    }

    public func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        showProgress(0, true, "Loading")
        // Assume "not a score" until this navigation's response says otherwise, so the
        // button can't linger from the previous page.
        scoreOnScreen = false
        saveBtn?.isHidden = true
    }

    public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        progressView?.isHidden = true
        saveBtn?.isHidden = !scoreOnScreen
        hintLabel?.text = scoreOnScreen
            ? "Tap Save to keep this score"
            : (webView.url?.host ?? "Open a score — it downloads here")
    }

    public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        // A navigation we refused for leaving IMSLP fails through here (a policy cancel).
        // Say why, and leave the page the player was on.
        if refusedOffsite {
            refusedOffsite = false
            progressView?.isHidden = true
            hintLabel?.text = "Only IMSLP pages open here"
            return
        }
        // Cancelled (-999) is normal when we convert a navigation into a download — the
        // download's own status then owns the bar, so leave it alone. But when nothing took
        // the navigation over, this used to fall through having changed NOTHING, stranding
        // the word "Loading…" on screen with no load behind it. That silent leftover is what
        // a stuck-forever import looks like from the outside; clear it.
        if (error as NSError).code == NSURLErrorCancelled {
            if !expectingDownload { restHint() }
            return
        }
        progressView?.isHidden = true
        hintLabel?.text = "Couldn't load: \(error.localizedDescription)"
    }

    /// The web content process died — almost always memory, and almost always a big scan.
    /// Nothing else notices: the view goes blank and every other callback stays silent, so
    /// without this the bar keeps whatever it last said forever. Reload the page we were on
    /// (blank with no explanation is the worst of both) and say what happened.
    public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        NSLog("[ImslpCapture] web content process terminated — reloading")
        progressView?.isHidden = true
        hintLabel?.text = "That page was too big to show — reloading"
        if webView.url != nil {
            webView.reload()
        } else if let call = pendingCall, let urlStr = call.getString("url"), let url = URL(string: urlStr) {
            webView.load(URLRequest(url: url)) // nothing to reload — go back to where we started
        }
    }

    public func webView(_ webView: WKWebView,
                        navigationResponse: WKNavigationResponse,
                        didBecome download: WKDownload) {
        download.delegate = self
        watch(download)
    }

    public func webView(_ webView: WKWebView,
                        navigationAction: WKNavigationAction,
                        didBecome download: WKDownload) {
        download.delegate = self
        watch(download)
    }

    /// Report a download's real byte progress. This is the number that was missing: the file
    /// is fetched exactly once, and while it arrives the bar counts instead of sitting still.
    private func watch(_ download: WKDownload) {
        expectingDownload = false
        downloadProgressObs = download.progress.observe(\.fractionCompleted, options: [.new]) {
            [weak self] p, _ in
            DispatchQueue.main.async { self?.showProgress(p.fractionCompleted, true, "Downloading") }
        }
        DispatchQueue.main.async { self.showProgress(0, true, "Downloading") }
    }

    // MARK: - WKUIDelegate — follow new-window links in place

    public func webView(_ webView: WKWebView,
                        createWebViewWith configuration: WKWebViewConfiguration,
                        for navigationAction: WKNavigationAction,
                        windowFeatures: WKWindowFeatures) -> WKWebView? {
        // IMSLP opens its download / score links in a new tab (target=_blank). A bare
        // WKWebView silently drops new-window requests, so the tap does nothing and the
        // page just spins. Load the request in THIS webview instead — then its response
        // is intercepted as a download like any other — after the same host check every
        // other navigation gets.
        if let url = navigationAction.request.url, navigationAction.targetFrame == nil {
            if Self.isAllowed(url) {
                webView.load(URLRequest(url: url))
            } else {
                hintLabel?.text = "Only IMSLP pages open here"
            }
        }
        return nil
    }

    // MARK: - WKDownloadDelegate

    public func download(_ download: WKDownload,
                        decideDestinationUsing response: URLResponse,
                        suggestedFilename: String,
                        completionHandler: @escaping (URL?) -> Void) {
        let name = suggestedFilename.isEmpty ? "score.pdf" : suggestedFilename
        downloadName = name
        // WKDownload refuses an existing path, so a UUID makes it certainly free.
        //
        // The name on disk is the UUID ALONE, not the IMSLP one. This path is handed to the
        // JS side and fetched back through Capacitor's file scheme, whose URL is built by
        // plain string concatenation — a '#' or '?' anywhere in an IMSLP filename would cut
        // the URL short and the score would read as missing. The human name travels
        // separately (`downloadName`), so nothing is lost by keeping the on-disk one dull.
        let ext = (name as NSString).pathExtension
        let dest = FileManager.default.temporaryDirectory
            .appendingPathComponent("imslp-\(UUID().uuidString).\(ext.isEmpty ? "pdf" : ext)")
        let stale = downloadURL
        downloadURL = dest
        completionHandler(dest)
        // A new score supersedes the last one. Now that every PDF downloads, browsing a few
        // in one sitting would otherwise pile up tens of MB apiece in tmp — and leave a
        // preview on screen showing a file nothing points at any more.
        DispatchQueue.main.async {
            if self.previewVC != nil { self.previewCloseTapped() }
            if let stale = stale { try? FileManager.default.removeItem(at: stale) }
        }
    }

    public func downloadDidFinish(_ download: WKDownload) {
        DispatchQueue.main.async {
            self.downloadProgressObs = nil
            self.restHint()
            // A PDF gets looked at before it's kept — that's what the player asked the app
            // for. Anything else (a .mxl/zip) has nothing to show, so it goes straight to
            // the save choice.
            if self.downloadName.lowercased().hasSuffix(".pdf"), self.downloadURL != nil {
                self.presentPreview()
            } else {
                self.offerSaveChoice()
            }
        }
    }

    public func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        DispatchQueue.main.async {
            self.downloadProgressObs = nil
            self.restHint()
            // Keep the webview open so the player can retry; don't resolve yet.
            let alert = UIAlertController(title: "Download failed",
                                          message: error.localizedDescription, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default))
            self.topVC()?.present(alert, animated: true)
        }
    }

    // MARK: - Preview the downloaded file (PDFKit, not the webview)

    /// Show the scan that just landed, read from the FILE — one download serves both the
    /// look and the save.
    ///
    /// PDFKit is what makes 65 pages viable: `PDFDocument` maps the file and renders pages
    /// as they're scrolled to, so opening is O(1) in page count. WKWebView's viewer, which
    /// this replaces, needed the whole document resident before drawing anything.
    private func presentPreview() {
        guard let host = webVC, let fileURL = downloadURL else { return }

        let vc = UIViewController()
        vc.modalPresentationStyle = .fullScreen
        vc.view.backgroundColor = .systemBackground

        let bar = UIView()
        bar.backgroundColor = .secondarySystemBackground
        let back = UIButton(type: .system)
        back.setTitle("✕", for: .normal)
        back.titleLabel?.font = .systemFont(ofSize: 18, weight: .semibold)
        back.addTarget(self, action: #selector(previewCloseTapped), for: .touchUpInside)
        let save = UIButton(type: .system)
        save.setTitle("⬇ Save", for: .normal)
        save.titleLabel?.font = .systemFont(ofSize: 16, weight: .semibold)
        save.addTarget(self, action: #selector(previewSaveTapped), for: .touchUpInside)
        let name = UILabel()
        name.text = downloadName
        name.font = .systemFont(ofSize: 12)
        name.textColor = .secondaryLabel
        name.textAlignment = .center
        name.lineBreakMode = .byTruncatingMiddle

        let body = UIView()
        if let doc = PDFDocument(url: fileURL) {
            let pdf = PDFView()
            pdf.document = doc
            pdf.autoScales = true
            pdf.displayMode = .singlePageContinuous
            pdf.displayDirection = .vertical
            pdf.backgroundColor = .systemGray5
            pdf.translatesAutoresizingMaskIntoConstraints = false
            body.addSubview(pdf)
            NSLayoutConstraint.activate([
                pdf.topAnchor.constraint(equalTo: body.topAnchor),
                pdf.leadingAnchor.constraint(equalTo: body.leadingAnchor),
                pdf.trailingAnchor.constraint(equalTo: body.trailingAnchor),
                pdf.bottomAnchor.constraint(equalTo: body.bottomAnchor),
            ])
        } else {
            // Unreadable here doesn't mean unusable — the app's own reader may still open it,
            // and refusing to save on our own preview's say-so would strand a good file.
            let msg = UILabel()
            msg.text = "Can't show this one — you can still save it."
            msg.font = .systemFont(ofSize: 15)
            msg.textColor = .secondaryLabel
            msg.textAlignment = .center
            msg.numberOfLines = 0
            msg.translatesAutoresizingMaskIntoConstraints = false
            body.addSubview(msg)
            NSLayoutConstraint.activate([
                msg.centerXAnchor.constraint(equalTo: body.centerXAnchor),
                msg.centerYAnchor.constraint(equalTo: body.centerYAnchor),
                msg.leadingAnchor.constraint(greaterThanOrEqualTo: body.leadingAnchor, constant: 24),
                msg.trailingAnchor.constraint(lessThanOrEqualTo: body.trailingAnchor, constant: -24),
            ])
        }

        for v in [bar, body, back, save, name] { v.translatesAutoresizingMaskIntoConstraints = false }
        vc.view.addSubview(body)
        vc.view.addSubview(bar)
        bar.addSubview(back)
        bar.addSubview(save)
        bar.addSubview(name)
        NSLayoutConstraint.activate([
            bar.topAnchor.constraint(equalTo: vc.view.safeAreaLayoutGuide.topAnchor),
            bar.leadingAnchor.constraint(equalTo: vc.view.leadingAnchor),
            bar.trailingAnchor.constraint(equalTo: vc.view.trailingAnchor),
            bar.heightAnchor.constraint(equalToConstant: 44),
            back.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 16),
            back.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            save.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -16),
            save.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            name.centerXAnchor.constraint(equalTo: bar.centerXAnchor),
            name.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            name.leadingAnchor.constraint(greaterThanOrEqualTo: back.trailingAnchor, constant: 8),
            name.trailingAnchor.constraint(lessThanOrEqualTo: save.leadingAnchor, constant: -8),
            body.topAnchor.constraint(equalTo: bar.bottomAnchor),
            body.leadingAnchor.constraint(equalTo: vc.view.leadingAnchor),
            body.trailingAnchor.constraint(equalTo: vc.view.trailingAnchor),
            body.bottomAnchor.constraint(equalTo: vc.view.bottomAnchor),
        ])

        previewVC = vc
        host.present(vc, animated: true)
    }

    /// Back to browsing. The downloaded file stays on disk until the capture ends or the next
    /// download replaces it, so closing the preview costs nothing but the view.
    @objc private func previewCloseTapped() {
        previewVC?.dismiss(animated: true)
        previewVC = nil
    }

    @objc private func previewSaveTapped() {
        offerSaveChoice()
    }

    // MARK: - Save choice (Ken's two options: into the app, or to Files)

    private func offerSaveChoice() {
        // From the TOP of the stack, which is the preview when one is open — a sheet aimed at
        // a covered controller never appears.
        guard let vc = topVC(), let fileURL = downloadURL else { return }
        let sheet = UIAlertController(title: downloadName, message: nil, preferredStyle: .actionSheet)
        sheet.addAction(UIAlertAction(title: "Save to Tentacle", style: .default) { _ in
            // Hand over the FILE, not its bytes.
            //
            // This used to read the whole download and resolve with `base64EncodedString()`.
            // On a small part that is invisible; on a real IMSLP scan it is a freeze. A 40 MB
            // `Data` plus a 53 MB base64 String, both built on the MAIN thread inside this
            // handler, then serialised through the bridge and evaluated into the web view —
            // which decoded it back with `atob` and a 40-million-iteration loop, and encoded
            // it AGAIN to write it out. The dismissal requested just below could not animate
            // while any of that ran, so the IMSLP page stayed on screen with a ✕ that did
            // nothing, and the web content process was usually memory-killed before the end.
            //
            // A path costs nothing to send. The JS side reads the bytes over Capacitor's own
            // file scheme and copies the file into place, so the scan never becomes a string.
            //
            // Clearing `downloadURL` first is what keeps it: `finish` deletes whatever is
            // still tracked there, and JS has not read the file yet. Cleanup moves to the JS
            // side, which knows when it is actually done with it.
            let path = fileURL.absoluteString
            self.downloadURL = nil
            self.finish([
                "status": "saved",
                "path": path,
                "filename": self.downloadName,
                "mimeType": "application/pdf",
            ])
        })
        sheet.addAction(UIAlertAction(title: "Save to Files", style: .default) { _ in
            let share = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
            share.completionWithItemsHandler = { _, _, _, _ in self.finish(["status": "files"]) }
            share.popoverPresentationController?.sourceView = vc.view
            share.popoverPresentationController?.sourceRect =
                CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.midY, width: 0, height: 0)
            vc.present(share, animated: true)
        })
        sheet.addAction(UIAlertAction(title: "Keep browsing", style: .cancel))
        sheet.popoverPresentationController?.sourceView = vc.view
        sheet.popoverPresentationController?.sourceRect =
            CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.midY, width: 0, height: 0)
        vc.present(sheet, animated: true)
    }

    /// Dismiss the webview, delete any temp file still ours, and resolve the JS call — the
    /// call at most once, the teardown every time.
    ///
    /// The teardown used to sit BEHIND the `pendingCall` guard, which made ✕ a dead button
    /// the moment a save had resolved: `closeTapped` came straight back here, found no call,
    /// and returned having touched nothing. So if the dismissal below had not actually
    /// landed — and while a 40 MB scan was being base64'd through the bridge it could not —
    /// the player was sealed inside the IMSLP webview with the only way out disabled.
    /// Closing a view has nothing to do with whether a promise is still outstanding, so it
    /// no longer asks. `webVC` is likewise left alone rather than nil'd: it is weak, so it
    /// clears itself once the controller is really gone, and until then a second ✕ can still
    /// reach the thing that is still on screen.
    private func finish(_ result: [String: Any]) {
        DispatchQueue.main.async {
            // Stop observing before the views go: a KVO token outliving its object is the
            // one way this teardown can crash.
            self.pageProgressObs = nil
            self.downloadProgressObs = nil
            self.expectingDownload = false
            self.previewVC = nil
            // Dismiss the CAPTURE, not merely whatever sits on top of it.
            //
            // `dismiss` sent to a controller that is itself presenting something dismisses
            // THAT one — so with the preview up, `webVC.dismiss()` closed the preview and
            // left the IMSLP webview exactly where it was. Every PDF save goes through that
            // preview, so "Save to Tentacle" landed the player back on IMSLP with their
            // score already open underneath, waiting on a ✕ they had to find themselves.
            // Asking webVC's PRESENTER to dismiss takes webVC and everything stacked above
            // it in one animation; the fallback covers a webVC that is somehow unpresented.
            if let host = self.webVC?.presentingViewController {
                host.dismiss(animated: true)
            } else {
                self.webVC?.dismiss(animated: true)
            }
            if let url = self.downloadURL {
                try? FileManager.default.removeItem(at: url)
                self.downloadURL = nil
            }
            guard let call = self.pendingCall else { return }
            self.pendingCall = nil
            call.resolve(result)
        }
    }
}


/**
 * Bridges the Apple Pencil DOUBLE-TAP to JS.
 *
 * The Pencil's double-tap is a `UIPencilInteraction` gesture delivered only to UIKit — a WKWebView
 * never forwards it — so the web reader (see `library/pencil.ts`) has no way to hear it without
 * this. On load we attach a `UIPencilInteraction` to the web view and forward every tap through
 * `notifyListeners`, matching the event-plugin shape `PracticeLockPlugin` uses.
 *
 * Lives in this already-compiled file, so it needs no Xcode/pbxproj change (same reason as the
 * other app-local plugins).
 */
@objc(PencilInteractionPlugin)
public class PencilInteractionPlugin: CAPPlugin, CAPBridgedPlugin, UIPencilInteractionDelegate {
    public let identifier = "PencilInteractionPlugin"
    public let jsName = "PencilInteraction"
    public let pluginMethods: [CAPPluginMethod] = []

    override public func load() {
        // The web view exists by load(); attach on the main thread to be safe.
        DispatchQueue.main.async { [weak self] in
            guard let self, let webView = self.bridge?.webView else { return }
            let interaction = UIPencilInteraction()
            interaction.delegate = self
            webView.addInteraction(interaction)
        }
    }

    public func pencilInteractionDidTap(_ interaction: UIPencilInteraction) {
        notifyListeners("doubleTap", data: nil)
    }
}

/**
 * SharedImport — drains PDFs the ShareExtension dropped into the App Group container.
 *
 * A share extension runs in its own sandbox and cannot write into ours, so it leaves
 * the shared PDF in the group container (group.com.tentacle.app, already used by the
 * widget). This plugin copies each file OUT of that container and into the app's own
 * Documents/Inbox — the exact place the existing shared-file import path already reads
 * from (state/useSharedImport → Filesystem.readFile) — then returns the file:// URLs so
 * the JS can route each through the Library capture pipeline. Registered in
 * capacitorDidLoad() above; called on launch and on resume.
 *
 * Lives in this already-compiled file, so it needs no Xcode/pbxproj change — same reason
 * as the other app-local plugins. project.pbxproj is git-ignored (per-machine, regenerated
 * by `npx cap sync`), so a plugin in its own .swift file is in no target on a fresh clone
 * and fails to compile ("Cannot find 'SharedImportPlugin' in scope").
 */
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

// MARK: - Document scan (VisionKit)

/**
 * Apple's document camera — the same capture Newzik rides — presented as a plugin so
 * the scanner can prefer it on iOS while the in-web camera remains the path everywhere
 * it doesn't exist (Android, simulator, unsupported devices). Capture is Apple's:
 * exposure, edge detection, auto-shutter, multi-page. Finishing stays OURS: the JS side
 * runs the returned pages through the same deskew / enhance / spread-split / PDF stack
 * as any other shot, which is the half VisionKit doesn't do.
 *
 * Pages come back as FILES, not base64: a multi-page scan is tens of MB, and base64
 * through the bridge's JSON is the documented wall (see fileBytes.ts). Each page is
 * written as a JPEG in the temporary directory and its file URL returned; the JS side
 * streams them over the asset scheme and deletes them.
 */
@objc(DocScanPlugin)
public class DocScanPlugin: CAPPlugin, CAPBridgedPlugin, VNDocumentCameraViewControllerDelegate {
    public let identifier = "DocScanPlugin"
    public let jsName = "DocScan"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scan", returnType: CAPPluginReturnPromise),
    ]

    private var pendingCall: CAPPluginCall?  // single-slot, like the other presenters here

    @objc func isAvailable(_ call: CAPPluginCall) {
        call.resolve(["available": VNDocumentCameraViewController.isSupported])
    }

    /// Present the document camera. Resolves once with { status }: "done" (carries
    /// `pages`, file URLs in scan order), "cancelled", "unavailable", or "error".
    @objc func scan(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard VNDocumentCameraViewController.isSupported else {
                call.resolve(["status": "unavailable"])
                return
            }
            guard self.pendingCall == nil else {
                call.reject("a scan is already in progress")
                return
            }
            guard let presenter = self.bridge?.viewController else {
                call.reject("no view controller to present from")
                return
            }
            call.keepAlive = true
            self.pendingCall = call
            let vc = VNDocumentCameraViewController()
            vc.delegate = self
            presenter.present(vc, animated: true)
        }
    }

    private func finish(_ result: [String: Any]) {
        pendingCall?.resolve(result)
        pendingCall = nil
    }

    public func documentCameraViewController(
        _ controller: VNDocumentCameraViewController,
        didFinishWith scan: VNDocumentCameraScan
    ) {
        controller.dismiss(animated: true)
        // Encode off the main thread: several full-resolution UIImages → JPEG is real
        // work, and the dismissal animation should not stutter behind it.
        DispatchQueue.global(qos: .userInitiated).async {
            var paths: [String] = []
            let dir = FileManager.default.temporaryDirectory
            let stamp = UUID().uuidString
            for i in 0..<scan.pageCount {
                guard let jpeg = scan.imageOfPage(at: i).jpegData(compressionQuality: 0.9) else {
                    continue
                }
                let url = dir.appendingPathComponent("docscan-\(stamp)-\(i).jpg")
                do {
                    try jpeg.write(to: url)
                    paths.append(url.absoluteString)
                } catch {
                    // A page that cannot be written is dropped rather than failing the
                    // whole scan — the remaining pages are still worth delivering.
                }
            }
            // `captured` is the count the user actually shot, not the count that made it
            // to the tmp dir. The two differ exactly when a page was dropped above (a
            // full disk mid-scan, an image that would not encode), and the JS side can
            // only tell the user "N of M could not be read" if M comes from here —
            // counted from the paths, a natively dropped page is indistinguishable from
            // one that was never scanned, and the gap is found later, on the stand.
            DispatchQueue.main.async {
                if paths.isEmpty {
                    self.finish([
                        "status": "error",
                        "message": "None of the \(scan.pageCount) scanned pages could be saved.",
                        "pages": paths,
                        "captured": scan.pageCount,
                    ])
                } else {
                    self.finish(["status": "done", "pages": paths, "captured": scan.pageCount])
                }
            }
        }
    }

    public func documentCameraViewControllerDidCancel(
        _ controller: VNDocumentCameraViewController
    ) {
        controller.dismiss(animated: true)
        finish(["status": "cancelled"])
    }

    public func documentCameraViewController(
        _ controller: VNDocumentCameraViewController,
        didFailWithError error: Error
    ) {
        controller.dismiss(animated: true)
        finish(["status": "error", "message": error.localizedDescription])
    }
}

// MARK: - App shield (Screen Time)

/**
 * Blocks the player's own chosen apps while a studio session is open — the
 * mechanism Opal and the other focus apps use, which is Apple's Screen Time API
 * rather than anything we invent:
 *
 *  • `FamilyControls` — one system consent prompt (`.individual`), then
 *    `FamilyActivityPicker`, the system's own list of apps, categories and web
 *    domains. The picker hands back **opaque tokens**: we never learn which apps
 *    were chosen, only how many. That is Apple's design, and it is also why the
 *    UI can say "12 blocked" and never "Instagram".
 *  • `ManagedSettings` — `store.shield.*` puts a system block screen behind each
 *    chosen app until we lift it. The icons stay on the Home Screen; nothing in
 *    iOS lets an app remove another app's icon. (Settings → Practice explains
 *    the Focus route for that.)
 *
 * **Requires the `com.apple.developer.family-controls` entitlement**, which is
 * Apple-granted on request and needs a paid developer account — see
 * `ios/App/App/SCREENTIME.md`. Without it `authorize` fails and every other
 * method reports `authorized: false`, so the JS layer simply never offers the
 * feature. Nothing here throws on a build that doesn't have it.
 *
 * Lives in this already-compiled file, like `PracticeLockPlugin`, so it needs no
 * Xcode/pbxproj change — which matters because the project file is git-ignored
 * and per-machine.
 *
 * **The lockout hazard, and what answers it.** A shield outlives the process
 * that set it: if we are killed mid-session the phone stays shielded with
 * nothing left to lift it. So `load()` clears the shield on every cold launch,
 * and the session re-applies it. The gap that leaves — killed, and never
 * relaunched — is covered by iOS itself: revoking Screen Time access for
 * Tentacle (or deleting the app) drops the shield. A custom block screen with a
 * "back to practice" button would need a ShieldConfiguration app extension, a
 * new target, and an App Group; deliberately not done yet.
 */
@objc(AppShieldPlugin)
public class AppShieldPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AppShieldPlugin"
    public let jsName = "AppShield"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "authorize", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pick", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shield", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unshield", returnType: CAPPluginReturnPromise),
    ]

    /// The player's picked apps, as an encoded FamilyActivitySelection. Plain
    /// UserDefaults, not the App Group: only this process reads it today, and a
    /// group would be one more entitlement to sign for no gain until the shield
    /// extensions exist.
    fileprivate static let selectionKey = "tentacle.appshield.selection"

    override public func load() {
        // Never inherit a shield from a process that is gone (see the note above).
        if #available(iOS 16.0, *) { AppShieldPlugin.clearShield() }
    }

    /// What the JS layer needs to decide whether to offer any of this:
    /// `available` = the OS is new enough, `authorized` = Screen Time access was
    /// granted (which is where a missing entitlement shows up), `count` = how
    /// many things are picked.
    @objc func status(_ call: CAPPluginCall) {
        guard #available(iOS 16.0, *) else {
            call.resolve(["available": false, "authorized": false, "count": 0])
            return
        }
        let selection = AppShieldPlugin.loadSelection()
        call.resolve([
            "available": true,
            "authorized": AuthorizationCenter.shared.authorizationStatus == .approved,
            "count": AppShieldPlugin.count(of: selection),
        ])
    }

    /// One system consent prompt. Resolves (never rejects) with the reason on
    /// failure — the overwhelmingly likely one being a build without the
    /// entitlement, which is a fact for the UI to state, not an error to throw.
    @objc func authorize(_ call: CAPPluginCall) {
        guard #available(iOS 16.0, *) else {
            call.resolve(["authorized": false, "error": "Screen Time needs iOS 16."])
            return
        }
        Task {
            do {
                try await AuthorizationCenter.shared.requestAuthorization(for: .individual)
                call.resolve(["authorized": true])
            } catch {
                call.resolve(["authorized": false, "error": error.localizedDescription])
            }
        }
    }

    /// Keeps the picker sheet's dismiss watcher alive while the sheet is up. The
    /// presentation controller holds its delegate weakly, so without an owner the
    /// watcher would be gone before the swipe it exists to notice.
    private var pickerDismissWatcher: ShieldPickerDismissWatcher?

    /// Present the system picker. The selection is saved here rather than passed
    /// back, because tokens are meaningless outside this process.
    ///
    /// The sheet has two ways out and the call must resolve on both. Done saves the
    /// selection and dismisses. A swipe-down is an interactive dismiss that reaches
    /// nothing but the presentation controller's delegate — and a call that never
    /// resolves leaves the Settings row's buttons disabled until the screen is
    /// remounted, with no timeout on the JS side able to reach a promise that is
    /// simply never settled. A swipe-down is a cancel: nothing is saved, and the row
    /// is told the count it already had.
    @objc func pick(_ call: CAPPluginCall) {
        guard #available(iOS 16.0, *) else {
            call.resolve(["count": 0])
            return
        }
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController else {
                call.reject("No view controller to present from")
                return
            }
            let model = ShieldSelectionModel(AppShieldPlugin.loadSelection())
            var hosting: UIHostingController<ShieldPickerView>?
            // One answer per call, whichever exit fires first. The delegate is only
            // told about interactive dismissals, so Done's programmatic dismiss cannot
            // reach it — but a guard costs nothing and a double resolve is a
            // Capacitor warning nobody would connect to this sheet.
            var answered = false
            let answer: (FamilyActivitySelection) -> Void = { selection in
                guard !answered else { return }
                answered = true
                self.pickerDismissWatcher = nil
                call.resolve(["count": AppShieldPlugin.count(of: selection)])
            }
            let view = ShieldPickerView(model: model) { selection in
                AppShieldPlugin.saveSelection(selection)
                hosting?.dismiss(animated: true)
                answer(selection)
            }
            let controller = UIHostingController(rootView: view)
            hosting = controller
            let watcher = ShieldPickerDismissWatcher {
                answer(AppShieldPlugin.loadSelection())
            }
            self.pickerDismissWatcher = watcher
            controller.presentationController?.delegate = watcher
            host.present(controller, animated: true)
        }
    }

    /// Raise the shield for whatever is picked. A no-op with nothing picked, so
    /// a session never blocks apps the player didn't choose.
    @objc func shield(_ call: CAPPluginCall) {
        guard #available(iOS 16.0, *),
              AuthorizationCenter.shared.authorizationStatus == .approved else {
            call.resolve(["shielded": false])
            return
        }
        let selection = AppShieldPlugin.loadSelection()
        guard AppShieldPlugin.count(of: selection) > 0 else {
            call.resolve(["shielded": false])
            return
        }
        let store = ManagedSettingsStore(named: AppShieldPlugin.storeName)
        store.shield.applications =
            selection.applicationTokens.isEmpty ? nil : selection.applicationTokens
        store.shield.applicationCategories =
            selection.categoryTokens.isEmpty
            ? nil
            : ShieldSettings.ActivityCategoryPolicy.specific(selection.categoryTokens)
        store.shield.webDomains =
            selection.webDomainTokens.isEmpty ? nil : selection.webDomainTokens
        call.resolve(["shielded": true])
    }

    @objc func unshield(_ call: CAPPluginCall) {
        if #available(iOS 16.0, *) { AppShieldPlugin.clearShield() }
        call.resolve()
    }

    // MARK: helpers

    @available(iOS 16.0, *)
    fileprivate static var storeName: ManagedSettingsStore.Name {
        ManagedSettingsStore.Name(rawValue: "tentacleStudioShield")
    }

    @available(iOS 16.0, *)
    fileprivate static func clearShield() {
        let store = ManagedSettingsStore(named: storeName)
        store.shield.applications = nil
        store.shield.applicationCategories = nil
        store.shield.webDomains = nil
    }

    @available(iOS 16.0, *)
    fileprivate static func loadSelection() -> FamilyActivitySelection {
        guard let data = UserDefaults.standard.data(forKey: selectionKey),
              let selection = try? JSONDecoder().decode(FamilyActivitySelection.self, from: data)
        else { return FamilyActivitySelection() }
        return selection
    }

    @available(iOS 16.0, *)
    fileprivate static func saveSelection(_ selection: FamilyActivitySelection) {
        guard let data = try? JSONEncoder().encode(selection) else { return }
        UserDefaults.standard.set(data, forKey: selectionKey)
    }

    /// Apps + categories + web domains. One number, because the UI has nothing
    /// else it is allowed to know.
    @available(iOS 16.0, *)
    fileprivate static func count(of selection: FamilyActivitySelection) -> Int {
        selection.applicationTokens.count
            + selection.categoryTokens.count
            + selection.webDomainTokens.count
    }
}

/// Hears the picker sheet being dragged away. `presentationControllerDidDismiss`
/// fires only for an interactive dismiss — never for the `dismiss(animated:)` the
/// Done button performs — so this is exactly the exit the Done closure cannot see.
final class ShieldPickerDismissWatcher: NSObject, UIAdaptivePresentationControllerDelegate {
    private let onDismiss: () -> Void
    init(onDismiss: @escaping () -> Void) { self.onDismiss = onDismiss }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        onDismiss()
    }
}

/// Holds the picker's selection while it is on screen. `FamilyActivityPicker`
/// wants a Binding, which needs something observable to bind to.
@available(iOS 16.0, *)
final class ShieldSelectionModel: ObservableObject {
    @Published var selection: FamilyActivitySelection
    init(_ selection: FamilyActivitySelection) { self.selection = selection }
}

/// The system picker with a Done button. Titles are English-only: this is native
/// UI, so the app's own DOM translator (i18n.ts) can't reach it, and the picker's
/// contents are localized by iOS regardless.
@available(iOS 16.0, *)
struct ShieldPickerView: View {
    @ObservedObject var model: ShieldSelectionModel
    let onDone: (FamilyActivitySelection) -> Void

    var body: some View {
        NavigationStack {
            FamilyActivityPicker(selection: $model.selection)
                .navigationTitle("Block while practising")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { onDone(model.selection) }
                    }
                }
        }
    }
}
