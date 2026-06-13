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

    @objc func update(_ call: CAPPluginCall) {
        guard let snapshot = call.getString("snapshot") else {
            call.reject("snapshot (JSON string) is required")
            return
        }
        guard let defaults = UserDefaults(suiteName: Self.appGroupId) else {
            call.reject("app group unavailable")
            return
        }
        defaults.set(snapshot, forKey: Self.snapshotKey)
        if #available(iOS 14.0, *) {
            WidgetCenter.shared.reloadAllTimelines()
        }
        call.resolve()
    }
}
