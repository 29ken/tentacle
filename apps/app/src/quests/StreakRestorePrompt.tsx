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
 */
import { useGamification, useStreakRestoreOffer } from "../state/useGamification.ts";
import { Mascot } from "./widgets.tsx";

export function StreakRestorePrompt() {
  const offer = useStreakRestoreOffer();
  const freezes = useGamification((s) => s.freezes);
  const restore = useGamification((s) => s.restoreStreak);
  const decline = useGamification((s) => s.declineRestore);

  if (!offer) return null;

  // One freeze per missed day, and the bank always covers the gap here.
  const cost = offer.days.length;

  return (
    <div className="streak-restore" role="dialog" aria-modal="true" aria-label="Restore your streak">
      <div className="streak-restore-card">
        <span className="streak-restore-mascot" aria-hidden="true">
          <Mascot happy={false} size={72} />
          <span className="streak-restore-flake">❄</span>
        </span>

        <h2>Your {offer.streak}-day streak broke</h2>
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
