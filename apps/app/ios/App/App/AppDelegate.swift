import UIKit
import AVFoundation
import Capacitor
import Security

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
    /// KVO token for the output-volume hook of `keepDefaultMode`; lives as long as the app.
    private var volumeObservation: NSKeyValueObservation?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // First, before the storyboard builds the WebView that reads the sign-in token.
        Self.forgetKeychainOnFreshInstall()
        configureAudioSession()
        // WKWebView's getUserMedia (tuner / latency calibration / grading) quietly
        // re-points the play-and-record session at the built-in receiver (earpiece)
        // when the mic opens, and leaves it there after the mic closes. That strands
        // output-only playback — the metronome and the startup sound — on the
        // earpiece (inaudible in the hand) even though .defaultToSpeaker was set at
        // launch, while audio played WITH the mic open (calibration) is fine. Watch
        // for route changes and push output back to the speaker whenever it lands on
        // the receiver, so playback is always audible again. WebKit's edits to the
        // session arrive as the same route changes, so this is also where the session
        // mode is put back (keepDefaultMode) — with the volume itself as a second hook,
        // since the swing that guard exists to stop is a change of `outputVolume`.
        NotificationCenter.default.addObserver(
            self, selector: #selector(handleAudioRouteChange(_:)),
            name: AVAudioSession.routeChangeNotification, object: nil)
        volumeObservation = AVAudioSession.sharedInstance().observe(\.outputVolume) { [weak self] session, _ in
            self?.keepDefaultMode(session)
        }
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

    // MARK: Reinstall = signed out

    /// UserDefaults key meaning "this install has launched at least once". It lives in
    /// the app container, so deleting the app deletes it — which is the whole point.
    static let installedMarkerKey = "tentacle.installed"

    /// UserDefaults key meaning "this install was found fresh and still owes the
    /// Keychain wipe". Written before the first attempt, cleared with the marker once
    /// the wipe has gone through. It exists because the on-disk check below is only
    /// good for one launch: the moment the WebView boots it writes to the container,
    /// so a later launch could no longer tell this install from an update and would
    /// keep the very items the failed attempt was meant to remove.
    static let keychainWipeOwedKey = "tentacle.keychainWipeOwed"

    /// iOS keeps an app's Keychain items when the app is deleted and hands them to the
    /// next install of the same bundle id. For a banking app that is a feature. Here it
    /// means the next person to install Tentacle on a family or classroom iPad opens it
    /// signed in as the last student: the bearer token outlives its owner, and nothing
    /// the JS side could check lives outside the container that was just deleted, so
    /// the JS side cannot tell a reinstall from an ordinary launch.
    ///
    /// The decision is therefore made here, natively, before the WebView boots. The
    /// marker above is absent in exactly two situations:
    ///
    ///   - a fresh install or a REINSTALL: the container is new, so nothing the app ever
    ///     wrote is on disk — Documents (the Filesystem plugin's Directory.Data), the
    ///     WebView's own store under Library/WebKit, Library/NoCloud — and any Keychain
    ///     item present belongs to whoever had this bundle id on this device before.
    ///     Delete them all, then set the marker.
    ///   - an UPDATE from a build that predates the marker: the container survived the
    ///     update, so the app's data is right there. Set the marker; keep everything.
    ///
    /// The on-disk check is what tells them apart. Its one gap: a pre-marker build that
    /// was installed but never launched has no data either and reads as a reinstall —
    /// harmless, a build that never ran never signed anyone in. An offloaded app keeps
    /// its container and reads as an update, as it should; an iCloud restore brings
    /// Library/Preferences back with the rest, so the marker returns with the data and
    /// the restored person stays signed in, as a restore should.
    ///
    /// The marker is set only once the wipe has actually gone through. SecItemDelete
    /// can fail for reasons that pass — errSecInteractionNotAllowed when the launch
    /// happens before the device's first unlock, the occasional errSecMissingEntitlement
    /// right after an install — and the wipe is one-shot: a marker written over a
    /// failure would leave the previous owner's token in place for good. A failed
    /// attempt leaves the marker absent and the owed flag set, so the next launch
    /// retries the wipe without consulting the disk again.
    private static func forgetKeychainOnFreshInstall() {
        let defaults = UserDefaults.standard
        if defaults.bool(forKey: installedMarkerKey) { return }
        if defaults.bool(forKey: keychainWipeOwedKey) {
            NSLog("Keychain wipe still owed from an earlier launch: retrying")
        } else if appDataIsOnDisk() {
            NSLog("install marker absent but app data on disk: an update, keeping the Keychain")
            defaults.set(true, forKey: installedMarkerKey)
            return
        } else {
            NSLog("install marker absent and no app data on disk: a fresh install, clearing the Keychain")
            defaults.set(true, forKey: keychainWipeOwedKey)
        }
        guard deleteEveryKeychainItem() else {
            NSLog("Keychain wipe incomplete: leaving the install marker unset so the next launch retries")
            return
        }
        defaults.removeObject(forKey: keychainWipeOwedKey)
        defaults.set(true, forKey: installedMarkerKey)
    }

    /// Has any build of this app written to this container? iOS creates some of these
    /// directories empty in a brand-new container, so existence proves nothing and
    /// only a non-empty one counts. Library/Caches is left out on purpose: iOS may
    /// purge it under pressure, so its absence would not mean a fresh install.
    static func appDataIsOnDisk(in home: URL = URL(fileURLWithPath: NSHomeDirectory())) -> Bool {
        let library = home.appendingPathComponent("Library")
        let placesOnlyTheAppWrites = [
            home.appendingPathComponent("Documents"),              // Filesystem plugin: Directory.Data / Documents
            library.appendingPathComponent("NoCloud"),             // Filesystem plugin: Directory.LibraryNoCloud
            library.appendingPathComponent("WebKit"),              // WKWebView: localStorage, IndexedDB, its caches
            library.appendingPathComponent("Application Support"),
            library.appendingPathComponent("Cookies"),
        ]
        return placesOnlyTheAppWrites.contains { dir in
            guard let entries = try? FileManager.default.contentsOfDirectory(atPath: dir.path) else { return false }
            return !entries.isEmpty
        }
    }

    /// Every Keychain item this app can see is one it (or a previous install of it)
    /// wrote: the app has no keychain-access-groups entitlement, so its default access
    /// group is the only one a query reaches. That covers the sign-in token the
    /// secure-storage plugin keeps (KeychainSwift: kSecClassGenericPassword, no service,
    /// no prefix) and whatever the sign-in SDKs persist for themselves. All five item
    /// classes are cleared so nothing is left for a future SDK to find either.
    ///
    /// Returns whether every class is now empty: each delete either succeeded or found
    /// nothing. Every class is attempted even after one fails, so a retry has less to
    /// do; any other status is logged with the class it came from and reported as a
    /// failure, because a class the call could not reach may still hold the token.
    private static func deleteEveryKeychainItem() -> Bool {
        let classes: [CFString] = [
            kSecClassGenericPassword, kSecClassInternetPassword,
            kSecClassKey, kSecClassCertificate, kSecClassIdentity,
        ]
        var wiped = true
        for itemClass in classes {
            let query: [CFString: Any] = [
                kSecClass: itemClass,
                // The plugin can mark items as iCloud-synchronizable; a query that does
                // not say "any" matches only the non-synchronizable ones and leaves the
                // token behind.
                kSecAttrSynchronizable: kSecAttrSynchronizableAny,
            ]
            let status = SecItemDelete(query as CFDictionary)
            if status != errSecSuccess && status != errSecItemNotFound {
                NSLog("Keychain wipe: SecItemDelete(\(itemClass)) returned \(status)")
                wiped = false
            }
        }
        return wiped
    }

    /// The app's record-capable session options: defaultToSpeaker keeps playback on
    /// the speaker (not the earpiece); allowBluetoothA2DP keeps Bluetooth output hi-fi
    /// while the mic stays on the built-in. Mode `.default` is deliberate — see
    /// `keepDefaultMode`. (AudioSessionPlugin.restore mirrors this.)
    static let recordOptions: AVAudioSession.CategoryOptions = [.defaultToSpeaker, .allowBluetoothA2DP]

    /// A play-and-record audio session, configured up front: without it iOS routes
    /// WKWebView playback to the earpiece once the mic opens, and Bluetooth falls
    /// back to the 16 kHz HFP profile — wrecking both the accompaniment and grading.
    private func configureAudioSession() {
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .default, options: Self.recordOptions)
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
        let session = AVAudioSession.sharedInstance()
        // Mode first: setCategory drops any output override, so the speaker redirect
        // has to come after it.
        keepDefaultMode(session)
        redirectReceiverToSpeaker(session)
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
    /// The mode guard does run (it leaves the category alone).
    private func reactivateAudioSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setActive(true)
            keepDefaultMode(session)
            redirectReceiverToSpeaker(session)
        } catch {
            NSLog("AVAudioSession re-activate failed, rebuilding: \(error)")
            configureAudioSession()
        }
    }

    /// WKWebView manages the AVAudioSession itself, and there is no public way to stop
    /// it (WebKit's MediaSessionManagerCocoa::updateSessionState; the management switch
    /// is hard-wired on in WKWebView). Whenever a getUserMedia capture is running — or
    /// Web Audio is audibly playing while the session is already `.playAndRecord` — it
    /// re-sets the session to `.playAndRecord` in `.videoChat` (or `.voiceChat`) mode.
    /// iOS treats the chat modes as a phone call, and a call has its OWN stored volume,
    /// separate from the media volume: the moment a tool starts — the tuner or bow
    /// control opening the mic, a metronome clicking under `.playAndRecord` — playback
    /// jumps from the media level the player set to the call level, wherever the last
    /// speakerphone call left it (often full), and drops back when the tool stops.
    /// We never asked for that mode: the app wants `.default` (media volume; no voice
    /// EQ / AGC on a violin) throughout, so put the MODE back. WebKit re-sets only on
    /// its own state changes (capture start/stop, an AudioContext resuming), each of
    /// which posts a route change — and the swing itself changes `outputVolume` — so
    /// both hooks land here. Each WebKit change costs one flip out and one back, at
    /// tool start, before the steady clicks. Only the mode is touched: the category
    /// the WebView chose (it drops to `.ambient` once a capture ends; the metronome
    /// screen picks `.ambient` on purpose) is left alone, and a session already in
    /// `.default` is not re-set, so the guard cannot ping-pong with itself.
    private func keepDefaultMode(_ session: AVAudioSession) {
        guard session.category == .playAndRecord,
              session.mode == .videoChat || session.mode == .voiceChat
        else { return }
        do {
            try session.setCategory(.playAndRecord, mode: .default, options: Self.recordOptions)
        } catch {
            NSLog("AVAudioSession .default mode reset failed: \(error)")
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

    // MARK: Remote notifications
    //
    // APNs hands the device token to the APP DELEGATE, and Capacitor's
    // PushNotifications plugin picks it up by observing these two notifications
    // (see PushNotificationsPlugin.swift, which subscribes to
    // `.capacitorDidRegisterForRemoteNotifications`). Nothing posts them for us:
    // this file was written by hand for the audio-session work and never carried
    // the push half of the Capacitor template. Without it `register()` never
    // resolves — the plugin rejects with "event
    // capacitorDidRegisterForRemoteNotifications not called" — so the app never
    // learns its token, never sends it to /community/push/register, and no push
    // notification can ever be delivered to iOS.

    func application(_ application: UIApplication,
                     didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(
            name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication,
                     didFailToRegisterForRemoteNotificationsWithError error: Error) {
        // Forwarded too, so the JS side gets a `registrationError` it can act on
        // rather than a promise that hangs for ever.
        NotificationCenter.default.post(
            name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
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
