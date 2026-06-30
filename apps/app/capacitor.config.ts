import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Capacitor wraps the built web app (apps/app/dist) as native iOS + Android apps
 * from this single TypeScript/React codebase.
 *
 *   npm run build            # produce dist/
 *   npx cap sync             # copy web + native deps into ios/ and android/
 *   npx cap open ios         # open the Xcode project
 *   npx cap open android     # open the Android Studio project
 *
 * Live reload during development (loads the Vite dev server on a device on the
 * same Wi-Fi): set server.url to your machine's LAN IP and run `npm run dev`.
 */
const config: CapacitorConfig = {
  appId: "com.tentacle.app",
  appName: "Tentacle",
  webDir: "dist",
  ios: {
    // Let our M3 top app bar own the area under the status bar.
    contentInset: "never",
  },
  // server: { url: "http://192.168.1.x:5173", cleartext: true },
  plugins: {
    LocalNotifications: {
      smallIcon: "ic_stat_tentacle",
      iconColor: "#b58a4a",
    },
  },
};

export default config;
