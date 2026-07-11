/**
 * Load a lesson's stored recording (state/lessonAudio.ts → IndexedDB) and expose
 * a playable object URL. The URL is revoked when the lesson changes or the view
 * unmounts, so a long recording isn't pinned in memory after you leave. Returns
 * null while loading and when no audio was saved (older lessons, storage off) —
 * the detail view then simply hides the player.
 */
import { useEffect, useState } from "react";
import { loadLessonAudio } from "../state/lessonAudio.ts";

export function useLessonAudioUrl(id: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setUrl(null);
    void loadLessonAudio(id).then((blob) => {
      if (cancelled || !blob) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id]);
  return url;
}
