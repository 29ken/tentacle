/**
 * WidgetBridge — the one-way pipe from the web app to the home-screen widgets.
 *
 * The gamification engine (src/state/widgetBridge.ts) calls update() with a
 * JSON snapshot whenever practice history changes; we drop it into the App
 * Group's UserDefaults (the only storage widgets can read) and ask WidgetKit
 * to redraw. Registered in TentacleViewController.capacitorDidLoad().
 */
import Capacitor
import Foundation
import WidgetKit

@objc(WidgetBridgePlugin)
public class WidgetBridgePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WidgetBridgePlugin"
    public let jsName = "WidgetBridge"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise),
    ]

    static let appGroupId = "group.com.tentacle.app"
    static let snapshotKey = "tentacle.widget.snapshot"
    static let skinKey = "tentacle.widget.skin"

    /// Either half may be sent on its own: practice data changes far more often
    /// than the skin, and picking a skin should recolour the widget without
    /// waiting for the next practice run to publish a snapshot.
    @objc func update(_ call: CAPPluginCall) {
        let snapshot = call.getString("snapshot")
        let skin = call.getString("skin")
        guard snapshot != nil || skin != nil else {
            call.reject("snapshot (JSON string) or skin is required")
            return
        }
        guard let defaults = UserDefaults(suiteName: Self.appGroupId) else {
            call.reject("app group unavailable")
            return
        }
        if let snapshot { defaults.set(snapshot, forKey: Self.snapshotKey) }
        if let skin { defaults.set(skin, forKey: Self.skinKey) }
        if #available(iOS 14.0, *) {
            WidgetCenter.shared.reloadAllTimelines()
        }
        call.resolve()
    }
}
