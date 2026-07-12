/**
 * iOS native video import — picks a video from Photos (or takes a video file
 * shared into the app) and extracts JUST its audio track on-device
 * (AudioExtractPlugin in TentacleViewController.swift, mono 64 kbps AAC ≈
 * 28 MB/hour), so a multi-GB lesson video becomes a small audio file BEFORE
 * upload. Uploading the raw video can't work: the hosted API caps lessons at
 * 80 MB and Cloudflare hard-resets bodies over 100 MB (see MAX_UPLOAD_MB in
 * api/lessons.ts).
 *
 * Availability is decided SYNCHRONOUSLY at module load, on purpose: the plugin
 * headers are injected before any app JS runs, and an earlier async version
 * (lazy import + promise + useEffect) was observed never delivering its
 * verdict on-device — the video-import option silently stayed hidden. A
 * plain boolean can't race anything. Off iOS, or on an older native build
 * without the plugin, everything here is a safe no-op and callers fall back
 * to the plain <input type="file"> path.
 */
import { Capacitor, registerPlugin } from "@capacitor/core";
import type { PluginListenerHandle } from "@capacitor/core";

interface ExtractResult {
  cancelled?: boolean;
  path?: string;
  size?: number;
  durationS?: number;
}

interface AudioExtractPlugin {
  pickAndExtract(): Promise<ExtractResult>;
  extract(options: { path: string }): Promise<ExtractResult>;
  cleanup(options: { path: string }): Promise<void>;
  addListener(
    eventName: "progress",
    listener: (data: { stage: string; progress: number }) => void,
  ): Promise<PluginListenerHandle>;
}

const plugin: AudioExtractPlugin | null =
  Capacitor.getPlatform() === "ios" && Capacitor.isPluginAvailable("AudioExtract")
    ? registerPlugin<AudioExtractPlugin>("AudioExtract")
    : null;

/** True when the native pick-a-video-and-extract-audio path exists (iOS with a
 *  new enough native build). Gates the "Video from Photos" import option. */
export function videoImportAvailable(): boolean {
  return plugin !== null;
}

/**
 * Run the native picker → audio-extract flow and return the audio as a Blob
 * ready for the normal lesson upload. Returns "cancelled" when the user backs
 * out of the picker, null when the native path isn't available. Progress
 * (stage "loading" while the video is copied out of Photos, "extracting"
 * during the audio export, both 0–100) streams via `onProgress`; the first
 * event is also the "a video was actually picked" signal.
 */
export async function pickVideoAudio(
  onProgress: (p: { stage: string; progress: number }) => void,
): Promise<Blob | "cancelled" | null> {
  if (!plugin) return null;
  const handle = await plugin.addListener("progress", (d) =>
    onProgress({ stage: String(d.stage), progress: Number(d.progress) || 0 }),
  );
  try {
    const res = await plugin.pickAndExtract();
    if (res.cancelled || !res.path) return "cancelled";
    return await fetchExtracted(plugin, res.path);
  } finally {
    void handle.remove();
  }
}

/**
 * Extract the audio track from a video file already on disk — a video shared
 * into the app ("Copy to Tentacle" → Documents/Inbox file:// URL). Same
 * contract as pickVideoAudio, minus the picker (so no "cancelled"). The input
 * file is consumed by the native side.
 */
export async function extractSharedVideo(
  fileUrl: string,
  onProgress: (p: { stage: string; progress: number }) => void,
): Promise<Blob | null> {
  if (!plugin) return null;
  const handle = await plugin.addListener("progress", (d) =>
    onProgress({ stage: String(d.stage), progress: Number(d.progress) || 0 }),
  );
  try {
    const res = await plugin.extract({ path: fileUrl });
    if (!res.path) return null;
    return await fetchExtracted(plugin, res.path);
  } finally {
    void handle.remove();
  }
}

/** Pull the extracted .m4a into the WebView, then delete it. The Capacitor
 *  local server streams it as a same-origin fetch — no base64 round-trip. */
async function fetchExtracted(p: AudioExtractPlugin, path: string): Promise<Blob> {
  const blob = await (await fetch(Capacitor.convertFileSrc(path))).blob();
  void p.cleanup({ path });
  return blob;
}
