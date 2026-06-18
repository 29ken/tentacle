/**
 * App-local Capacitor plugins are registered here (the documented pattern:
 * subclass CAPBridgeViewController, set it as the storyboard's custom class,
 * register instances in capacitorDidLoad).
 */
import AudioToolbox
import Capacitor
import UIKit

class TentacleViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(WidgetBridgePlugin())
        bridge?.registerPluginInstance(SilentModePlugin())
    }

    // Lock the app to portrait. The Info.plist orientation keys are the app-wide
    // allow-list, but pinning the root view controller too guarantees the WebView
    // never rotates to landscape even if a plugin requests it at runtime.
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        .portrait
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
