/**
 * When the performing stage — the full-screen sheet a take is played on — is on the
 * screen, and when it is showing.
 *
 * Two different questions, because the stage is MOUNTED EARLY AND SHOWN LATE (see
 * `PerformStage`): it exists from the moment the screen has a sheet so its engraving is
 * laid out and ready on the beat, and `open` only flips its visibility.
 *
 * WHAT IT IS MOUNTED FOR. A finished take's deep report normally takes the stage's place
 * — the graded, annotated sheet is what the take was for, and two full engravings of the
 * same piece is a lot of memory to hold for no reason. But the stage is also the only
 * surface that renders the run's transport for a piece with notation: the count-in
 * numeral, the metronome, the note strip, Reset and "Stop & analyze" are all on it, and
 * a `stageOnly` piece has no setup screen behind it holding a second copy. So a run
 * outranks a report. Without that rule a deep report requested for the PREVIOUS take —
 * a whole-take analysis takes many seconds, and the player is free to press Play again
 * meanwhile — would arrive mid-take and unmount the stage under a run still going, with
 * no way left on screen to stop it or analyze it.
 *
 * And so does asking for it. Once the report has the screen, a `stageOnly` piece has no
 * setup screen behind it with a Play button: the report's tempo-coach button is the only
 * way into another go, and it does not exist for a partial take or a full-tempo clear.
 * "Back to the sheet" is the way back, and it has to work AFTER the report too — which
 * means the stage mounts again when asked for, cold, and leaves again when closed. The
 * memory argument above is about holding two engravings for no reason; a sheet the
 * player asked for is not that.
 */
export interface StagePresence {
  /** Is the stage in the tree at all (laid out, possibly hidden)? */
  mounted: boolean;
  /** Is it visible — covering the screen with the sheet? */
  open: boolean;
}

export function stagePresence(args: {
  /** Does this piece have notation to put on the stage? */
  hasSheet: boolean;
  /** Is a take under way (count-in or playing)? */
  running: boolean;
  /** Has the sheet been asked for — Play, the preview, "Back to the sheet"? */
  stageOpen: boolean;
  /** Has a server deep report landed for the take on screen? */
  hasReport: boolean;
}): StagePresence {
  const mounted = args.hasSheet && (args.running || args.stageOpen || !args.hasReport);
  return { mounted, open: mounted && (args.stageOpen || args.running) };
}
