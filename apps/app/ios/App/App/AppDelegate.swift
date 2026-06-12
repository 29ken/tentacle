import UIKit
import AVFoundation
import Capacitor

@main
class AppDelegate: UIResponder, UIApplicationDelegate {

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // A play-and-record audio session, configured up front: without it iOS
        // routes WKWebView playback to the earpiece once the mic opens, and
        // Bluetooth falls back to the 16 kHz HFP profile — wrecking both the
        // accompaniment and grading. defaultToSpeaker keeps playback on the
        // speaker; allowBluetoothA2DP keeps Bluetooth output hi-fi while the
        // mic stays on the built-in (the route a violinist actually wants).
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .default,
                                    options: [.defaultToSpeaker, .allowBluetoothA2DP])
            try session.setActive(true)
        } catch {
            NSLog("AVAudioSession setup failed: \(error)")
        }
        return true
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
