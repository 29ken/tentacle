/**
 * Best-effort headphone detection for the accompaniment gate.
 *
 * Playing the melody guide through *speakers* while we score the mic would bleed
 * the guide into the recording and wreck grading. Headphones remove that, so the
 * melody option is only offered when we believe headphones are connected.
 *
 * On iOS the active output route is knowable for certain (native AudioRoute plugin
 * → `AVAudioSession.currentRoute`), so we use it directly: an AUTHORITATIVE answer.
 * Elsewhere the web platform gives no reliable "are headphones plugged in" API, so
 * we fall back to a heuristic over `enumerateDevices()` output labels (available
 * once mic permission is granted, which it is during live play). The heuristic can
 * be wrong, so the UI pairs it with an explicit "I'm using headphones" confirmation
 * — but that honor-system confirmation must NOT override an authoritative answer
 * (see `guideAllowed`), or a user on the speaker could unlock the guide and bleed
 * it into grading.
 */
import { detectAudioRoute } from "../audio/audioRoute.ts";

export interface HeadphoneStatus {
  /** Our best guess that headphones are connected. */
  likely: boolean;
  /** Whether we could read device labels at all (false => truly unknown). */
  known: boolean;
  /** True when this came from the native iOS audio route — a certain answer the
   *  honor-system "I'm using headphones" confirmation must not override. */
  authoritative: boolean;
  /** Human-readable reason / matched device, for a hint. */
  reason: string;
}

const HEADPHONE_RX = /head(phone|set)|earphone|ear ?bud|airpod|buds|bluetooth|hands-?free|a2dp/i;
const SPEAKER_RX = /speaker|built-?in|internal|display audio|imac|macbook speaker/i;

export async function detectHeadphones(): Promise<HeadphoneStatus> {
  // iOS: the real output route trumps everything — it can't be faked, so the
  // confirmation checkbox can't lie the guide onto the speaker.
  const route = await detectAudioRoute();
  if (route) {
    return {
      likely: route.external,
      known: true,
      authoritative: true,
      reason: route.external ? route.name || route.port : "playing through the speaker",
    };
  }
  try {
    if (!navigator.mediaDevices?.enumerateDevices) {
      return { likely: false, known: false, authoritative: false, reason: "device enumeration unavailable" };
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    const outputs = devices.filter((d) => d.kind === "audiooutput");
    const labelled = outputs.filter((d) => d.label);
    if (labelled.length === 0) {
      return { likely: false, known: false, authoritative: false, reason: "output labels unavailable (grant mic access)" };
    }
    const hp = labelled.find((d) => HEADPHONE_RX.test(d.label));
    if (hp) return { likely: true, known: true, authoritative: false, reason: hp.label };
    const onlySpeakers = labelled.every((d) => SPEAKER_RX.test(d.label));
    if (onlySpeakers) {
      return { likely: false, known: true, authoritative: false, reason: "built-in speakers" };
    }
    // Some non-speaker output we can't classify — don't claim headphones.
    return { likely: false, known: true, authoritative: false, reason: labelled[0].label };
  } catch {
    return { likely: false, known: false, authoritative: false, reason: "detection failed" };
  }
}

/**
 * May the melody guide sound, given detection and the user's "I'm using headphones"
 * confirmation? The confirmation is an honor-system fallback for platforms with no
 * real route signal — but when detection is AUTHORITATIVE (native iOS route) it wins
 * outright, so a user on the speaker can't tick the box and bleed the guide into
 * grading.
 */
export function guideAllowed(hp: HeadphoneStatus | null, confirmed: boolean): boolean {
  if (hp?.authoritative) return hp.likely;
  return (hp?.likely ?? false) || confirmed;
}

/** True when we KNOW (authoritatively) audio is on the speaker — so the honor-system
 *  confirmation is pointless and the guide is hard-blocked. */
export function knownOnSpeaker(hp: HeadphoneStatus | null): boolean {
  return !!hp && hp.authoritative && !hp.likely;
}
