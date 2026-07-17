/**
 * App-local Capacitor plugins are registered here (the documented pattern:
 * subclass CAPBridgeViewController, set it as the storyboard's custom class,
 * register instances in capacitorDidLoad).
 */
import AudioToolbox
import AutomaticAssessmentConfiguration
import AVFoundation
import Capacitor
import PhotosUI
import UIKit
import UniformTypeIdentifiers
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
    /// mixes with other audio (a backing track keeps playing). There's no mic on this
    /// screen, so we don't need `.playAndRecord`. The category is changed in place on
    /// the already-active session, so the WebView's running AudioContext isn't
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

    /// Autonomous Single App Mode — automatic on supervised devices only.
    @objc func requestGuidedAccess(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        DispatchQueue.main.async {
            UIAccessibility.requestGuidedAccessSession(enabled: enabled) { success in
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

    /// Same extraction pipeline for a video file already on disk — a video the
    /// user shared into the app ("Copy to Tentacle" → Documents/Inbox). The
    /// input file is consumed (deleted) once extraction ends either way.
    @objc func extract(_ call: CAPPluginCall) {
        guard let raw = call.getString("path"), !raw.isEmpty else {
            call.reject("path is required")
            return
        }
        let url = raw.hasPrefix("file://")
            ? (URL(string: raw) ?? URL(fileURLWithPath: raw))
            : URL(fileURLWithPath: raw)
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

    /** Delete the extracted .m4a once the web layer is done with it. */
    @objc func cleanup(_ call: CAPPluginCall) {
        if let path = call.getString("path") {
            try? FileManager.default.removeItem(atPath: path)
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
