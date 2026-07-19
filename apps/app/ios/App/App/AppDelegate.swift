import UIKit
import AVFoundation
import Capacitor

@main
class AppDelegate: UIResponder, UIApplicationDelegate {

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        configureAudioSession()
        // WKWebView's getUserMedia (tuner / latency calibration / grading) quietly
        // re-points the play-and-record session at the built-in receiver (earpiece)
        // when the mic opens, and leaves it there after the mic closes. That strands
        // output-only playback — the metronome and the startup sound — on the
        // earpiece (inaudible in the hand) even though .defaultToSpeaker was set at
        // launch, while audio played WITH the mic open (calibration) is fine. Watch
        // for route changes and push output back to the speaker whenever it lands on
        // the receiver, so playback is always audible again.
        NotificationCenter.default.addObserver(
            self, selector: #selector(handleAudioRouteChange(_:)),
            name: AVAudioSession.routeChangeNotification, object: nil)
        // We have no UIBackgroundModes:audio, so iOS DEACTIVATES our session whenever
        // the app is suspended (screen sleep, app switcher) or interrupted (call, Siri,
        // alarm) — and it never re-activates it for us. A dead session doesn't just mute
        // playback: it poisons the silent-switch probe (SilentModePlugin), whose timing
        // trick reads "sound finished instantly" as "the phone is on silent", which
        // latches audio/silentGate.ts to muted and gags the whole app until a relaunch.
        // Re-activate on both signals so a session outlives sleep.
        NotificationCenter.default.addObserver(
            self, selector: #selector(handleAudioInterruption(_:)),
            name: AVAudioSession.interruptionNotification, object: nil)
        NotificationCenter.default.addObserver(
            self, selector: #selector(handleDidBecomeActive),
            name: UIApplication.didBecomeActiveNotification, object: nil)
        return true
    }

    /// A play-and-record audio session, configured up front: without it iOS routes
    /// WKWebView playback to the earpiece once the mic opens, and Bluetooth falls
    /// back to the 16 kHz HFP profile — wrecking both the accompaniment and grading.
    /// defaultToSpeaker keeps playback on the speaker; allowBluetoothA2DP keeps
    /// Bluetooth output hi-fi while the mic stays on the built-in.
    private func configureAudioSession() {
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .default,
                                    options: [.defaultToSpeaker, .allowBluetoothA2DP])
            try session.setActive(true)
            redirectReceiverToSpeaker(session)
        } catch {
            // .playAndRecord needs microphone permission to activate; on a fresh
            // install (before the mic prompt) setActive can throw, which would
            // otherwise leave the app on the default .soloAmbient session — that
            // obeys the silent switch and can route oddly, silencing ALL playback
            // (metronome included). Fall back to a playback-only session so audio
            // still sounds: .playback ignores the silent switch and needs no mic.
            // The full .playAndRecord routing returns on the next launch, once
            // microphone permission has been granted.
            NSLog("AVAudioSession .playAndRecord setup failed, falling back to .playback: \(error)")
            do {
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(.playback, mode: .default)
                try session.setActive(true)
            } catch {
                NSLog("AVAudioSession .playback fallback also failed: \(error)")
            }
        }
    }

    @objc private func handleAudioRouteChange(_ note: Notification) {
        redirectReceiverToSpeaker(AVAudioSession.sharedInstance())
    }

    /// An interruption ended (the call hung up, Siri dismissed) — take the session back.
    /// `.began` needs nothing: iOS has already taken it away.
    @objc private func handleAudioInterruption(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw),
              type == .ended
        else { return }
        reactivateAudioSession()
    }

    /// Back on screen. The session may have been deactivated while we were away with no
    /// interruption notice at all (plain suspend), so re-activate unconditionally.
    @objc private func handleDidBecomeActive() {
        reactivateAudioSession()
    }

    /// Re-activate the EXISTING session without touching its category: the metronome
    /// screen deliberately runs `.ambient` (AudioSessionPlugin.respectSilentSwitch), and
    /// re-asserting `.playAndRecord` here would silently break its silent-switch handling.
    /// Only if activation genuinely fails do we rebuild the category from scratch.
    private func reactivateAudioSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setActive(true)
            redirectReceiverToSpeaker(session)
        } catch {
            NSLog("AVAudioSession re-activate failed, rebuilding: \(error)")
            configureAudioSession()
        }
    }

    /// If the active output is the built-in receiver (earpiece) — where WKWebView's
    /// getUserMedia strands the play-and-record route — push output back to the
    /// speaker so output-only playback is heard. Bluetooth/headphone routes are not
    /// the receiver, so they're left exactly as the user connected them. Forcing the
    /// speaker itself fires another route change, but by then the output is the
    /// speaker (not the receiver), so the guard stops it — no feedback loop.
    private func redirectReceiverToSpeaker(_ session: AVAudioSession) {
        guard session.currentRoute.outputs.contains(where: { $0.portType == .builtInReceiver })
        else { return }
        try? session.overrideOutputAudioPort(.speaker)
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate. Save data if appropriate.
    }

    // MARK: UIScene lifecycle
    // Adopt the UIScene lifecycle (modern iOS requires it — the legacy app-based
    // window lifecycle now asserts). The window + URL/activity handling move to
    // SceneDelegate below; the Main storyboard still provides the root
    // CAPBridgeViewController via UISceneStoryboardFile in Info.plist.

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration", sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }

    func application(_ application: UIApplication,
                     didDiscardSceneSessions sceneSessions: Set<UISceneSession>) {
    }
}

/// Scene delegate for the UIScene lifecycle. The Main storyboard supplies the
/// window and root `CAPBridgeViewController`; this forwards any launch / deep-link
/// URLs and Universal Link activities to Capacitor (which, pre-scene, the app
/// delegate's `open url` / `continue userActivity` callbacks handled).
class SceneDelegate: UIResponder, UIWindowSceneDelegate {

    var window: UIWindow?

    func scene(_ scene: UIScene,
               willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        // The window is created automatically from Main.storyboard.
        if let urlContext = connectionOptions.urlContexts.first {
            forwardOpen(urlContext)
        }
        for activity in connectionOptions.userActivities {
            forwardContinue(activity)
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        if let urlContext = URLContexts.first {
            forwardOpen(urlContext)
        }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        forwardContinue(userActivity)
    }

    private func forwardOpen(_ urlContext: UIOpenURLContext) {
        ApplicationDelegateProxy.shared.application(
            UIApplication.shared,
            open: urlContext.url,
            options: [
                .sourceApplication: urlContext.options.sourceApplication as Any,
                .annotation: urlContext.options.annotation as Any
            ]
        )
    }

    private func forwardContinue(_ userActivity: NSUserActivity) {
        ApplicationDelegateProxy.shared.application(
            UIApplication.shared,
            continue: userActivity,
            restorationHandler: { _ in }
        )
    }
}
