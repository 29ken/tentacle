/**
 * Single entry point for opening the microphone, with a clear failure message.
 *
 * `navigator.mediaDevices` only exists in a SECURE CONTEXT. The installed app
 * loads from capacitor://localhost (secure) so the mic works — but the live-reload
 * dev server serves the app over plain http://<LAN-ip> (insecure), where the
 * browser/WKWebView leaves `mediaDevices` undefined. Calling `.getUserMedia` then
 * throws the cryptic "undefined is not an object"; this turns it into something
 * actionable instead.
 */
export async function getMicStream(constraints: MediaStreamConstraints): Promise<MediaStream> {
  const md = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  if (!md || typeof md.getUserMedia !== "function") {
    throw new Error(
      "Microphone unavailable. The mic needs a secure connection — open the installed " +
        "app rather than the live-reload dev server (which runs over http).",
    );
  }
  return md.getUserMedia(constraints);
}
