/**
 * Best-effort headphone detection for the accompaniment gate.
 *
 * Playing the melody/drone through *speakers* while we score the mic would bleed
 * the guide into the recording and wreck grading. Headphones remove that, so the
 * melody/drone options are only offered when we believe headphones are connected.
 *
 * The web platform gives no reliable "are headphones plugged in" API, so this is a
 * heuristic over `enumerateDevices()` output labels (available once mic permission
 * is granted, which it is during live play). It can be wrong, so the UI always
 * pairs it with an explicit "I'm wearing headphones" confirmation — detection just
 * sets the sensible default.
 */

export interface HeadphoneStatus {
  /** Our best guess that headphones are connected. */
  likely: boolean;
  /** Whether we could read device labels at all (false => truly unknown). */
  known: boolean;
  /** Human-readable reason / matched device, for a hint. */
  reason: string;
}

const HEADPHONE_RX = /head(phone|set)|earphone|ear ?bud|airpod|buds|bluetooth|hands-?free|a2dp/i;
const SPEAKER_RX = /speaker|built-?in|internal|display audio|imac|macbook speaker/i;

export async function detectHeadphones(): Promise<HeadphoneStatus> {
  try {
    if (!navigator.mediaDevices?.enumerateDevices) {
      return { likely: false, known: false, reason: "device enumeration unavailable" };
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    const outputs = devices.filter((d) => d.kind === "audiooutput");
    const labelled = outputs.filter((d) => d.label);
    if (labelled.length === 0) {
      return { likely: false, known: false, reason: "output labels unavailable (grant mic access)" };
    }
    const hp = labelled.find((d) => HEADPHONE_RX.test(d.label));
    if (hp) return { likely: true, known: true, reason: hp.label };
    const onlySpeakers = labelled.every((d) => SPEAKER_RX.test(d.label));
    if (onlySpeakers) {
      return { likely: false, known: true, reason: "built-in speakers" };
    }
    // Some non-speaker output we can't classify — don't claim headphones.
    return { likely: false, known: true, reason: labelled[0].label };
  } catch {
    return { likely: false, known: false, reason: "detection failed" };
  }
}
