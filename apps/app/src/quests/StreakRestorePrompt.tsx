/**
 * The one moment a streak-freeze is spent: a streak just broke, and the player
 * is asked whether to buy it back.
 *
 * Freezes are never spent silently — sync() only stocks the bank, so this
 * prompt is the whole spending path. One freeze covers one missed day and the
 * bank must cover the gap outright (restoreOffer / planFreezes decide that), so
 * an offer that can't be honoured simply never appears.
 *
 * Mounted beside QuestToaster in main.tsx rather than inside App, so it survives
 * tab switches and pushed views. Its layer sits under the boot veil, Welcome and
 * WelcomeBack, so a launch, onboarding or a sign-in greeting is never talked
 * over — the prompt is simply already there when they lift.
 *
 * IT BELONGS TO ARRIVING, NOT TO PRACTISING. A standing offer is not enough to
 * open it: the player has to be standing on the home screen (useHomeShowing —
 * boot veil down, home tab, nothing pushed, no first-run overlay), which is
 * where opening the app puts them. So the question is asked on the way in, and
 * never lands in the middle of a scale — the way it did while the offer was
 * still measured at today, so grading a take could conjure one mid-session
 * (see history.brokenStreak). And arriving in an account is the moment its
 * backup lands: there is no offer before that (useStreakRestoreOffer), because
 * until then the wallet on this device is not the account's, and a freeze spent
 * from it would be taken by the pull as the account's balance.
 *
 * Once it opens it LATCHES until it is answered, so nothing behind it can pull
 * it back off screen mid-decision; answering clears the offer, which unlatches
 * it for whatever streak breaks next.
 */
import { useEffect, useState } from "react";
import { useFreezeBalance, useGamification, useStreakRestoreOffer } from "../state/useGamification.ts";
import { useHomeShowing } from "../state/useHomeShowing.ts";
import { Mascot } from "./widgets.tsx";

export function StreakRestorePrompt() {
  const offer = useStreakRestoreOffer();
  const onHome = useHomeShowing((s) => s.showing);
  const freezes = useFreezeBalance();
  const restore = useGamification((s) => s.restoreStreak);
  const decline = useGamification((s) => s.declineRestore);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!offer) setOpen(false);
    else if (onHome) setOpen(true);
  }, [offer, onHome]);

  if (!offer || !open) return null;

  // One freeze per missed day, and the bank always covers the gap here.
  const cost = offer.days.length;

  return (
    <div className="streak-restore" role="dialog" aria-modal="true" aria-label="Restore your streak">
      <div className="streak-restore-card">
        <span className="streak-restore-mascot" aria-hidden="true">
          <Mascot happy={false} size={72} />
          <span className="streak-restore-flake">❄</span>
        </span>

        <h2>Your {offer.broke}-day streak broke</h2>
        <p className="streak-restore-body">
          {cost === 1 ? "You missed a day — a freeze" : `You missed ${cost} days — ${cost} freezes`}{" "}
          can bring it back.
        </p>
        <p className="streak-restore-cost">
          ❄ {cost} of your {freezes} · {freezes - cost} left after
        </p>

        <button className="primary" onClick={() => restore(offer)}>
          Restore my streak
        </button>
        <button className="tonal streak-restore-no" onClick={() => decline(offer.anchor)}>
          Let it go
        </button>
      </div>
    </div>
  );
}
