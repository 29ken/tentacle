/**
 * App-local Capacitor plugins are registered here (the documented pattern:
 * subclass CAPBridgeViewController, set it as the storyboard's custom class,
 * register instances in capacitorDidLoad).
 */
import Capacitor
import UIKit

class TentacleViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(WidgetBridgePlugin())
    }

    // Lock the app to portrait. The Info.plist orientation keys are the app-wide
    // allow-list, but pinning the root view controller too guarantees the WebView
    // never rotates to landscape even if a plugin requests it at runtime.
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        .portrait
    }
}
