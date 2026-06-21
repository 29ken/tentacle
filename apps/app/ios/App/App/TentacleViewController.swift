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
}
