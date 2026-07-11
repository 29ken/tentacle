/**
 * iOS native video import — picks a video from Photos (or takes a video file
 * shared into the app) and extracts JUST its audio track on-device
 * (AudioExtractPlugin in TentacleViewController.swift, mono 64 kbps AAC ≈
 * 28 MB/hour), so a multi-GB lesson video becomes a small audio file BEFORE
 * upload. Uploading the raw video can't work: the hosted API caps lessons at
 * 80 MB and Cloudflare hard-resets bodies over 100 MB (see MAX_UPLOAD_MB in
 * api/lessons.ts). Every call is a safe no-op off iOS or on an older native
 * build without the plugin — the caller falls back to the plain
 * <input type="file"> path.
 */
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

let plugin: AudioExtractPlugin | null | undefined;

async function get(): Promise<AudioExtractPlugin | null> {
  if (plugin === undefined) {
    const { Capacitor, registerPlugin } = await import("@capacitor/core");
    plugin =
      Capacitor.getPlatform() === "ios" && Capacitor.isPluginAvailable("AudioExtract")
        ? registerPlugin<AudioExtractPlugin>("AudioExtract")
        : null;
  }
  return plugin ?? null;
}

/** True when the native pick-a-video-and-extract-audio path exists (iOS with a
 *  new enough native build). Gates the dedicated "Import video" button. */
export async function videoImportAvailable(): Promise<boolean> {
  try {
    return (await get()) !== null;
  } catch {
    return false;
  }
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
  const p = await get();
  if (!p) return null;
  const handle = await p.addListener("progress", (d) =>
    onProgress({ stage: String(d.stage), progress: Number(d.progress) || 0 }),
  );
  try {
    const res = await p.pickAndExtract();
    if (res.cancelled || !res.path) return "cancelled";
    return await fetchExtracted(p, res.path);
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
  const p = await get();
  if (!p) return null;
  const handle = await p.addListener("progress", (d) =>
    onProgress({ stage: String(d.stage), progress: Number(d.progress) || 0 }),
  );
  try {
    const res = await p.extract({ path: fileUrl });
    if (!res.path) return null;
    return await fetchExtracted(p, res.path);
  } finally {
    void handle.remove();
  }
}

/** Pull the extracted .m4a into the WebView, then delete it. The Capacitor
 *  local server streams it as a same-origin fetch — no base64 round-trip. */
async function fetchExtracted(p: AudioExtractPlugin, path: string): Promise<Blob> {
  const { Capacitor } = await import("@capacitor/core");
  const blob = await (await fetch(Capacitor.convertFileSrc(path))).blob();
  void p.cleanup({ path });
  return blob;
}
