/**
 * "Is this your practice?" — the one question absorption used to answer by itself.
 *
 * Practising signed out is fully supported: the work accrues into an ANONYMOUS
 * bucket on the device, and signing in merges that bucket into the account (see
 * state/accountScope). That merge assumed the person signing in is the person who
 * practised — true of a personal phone, false of a shared one. On a class iPad the
 * anonymous bucket is ONE pile with no separation in it, so the first student to
 * sign in inherited everyone's: studio minutes SUMMED, history unioned, streak and
 * XP at the pile's maximum, and then synced up to the server as theirs, where it
 * reaches the leaderboard, the daily goal and a teacher's gradebook.
 *
 * The pile is not only minutes and takes: the markings drawn on a part and the
 * scans imported onto the device ride along with it, and are named here for the
 * same reason — the answer either hands them to this account or deletes them.
 *
 * So when the anonymous bucket holds real practice, accountScope holds the merge
 * and raises a claim instead. This asks it. Answering keeps the merge (the phone
 * case, and the whole point of "practise first, sign up later") or drops it.
 *
 * Mounted once at the app root, after the Welcome/greeting flow has cleared — the
 * question follows a sign-in, so it must not land on top of the screen that caused
 * it. An unanswered claim survives a kill and is put again on the next launch.
 */
import { useEffect, useSyncExternalStore, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { accountScope } from "../state/accountScope.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { claimKinds } from "./claimCopy.ts";
import { useTf } from "../i18n.ts";

export function ClaimAnonPrompt() {
  const tf = useTf();
  const claim = useSyncExternalStore(accountScope.onClaimChange, accountScope.pendingClaim);
  const username = useCommunityAuth((s) => s.user?.username ?? null);

  // Recompute a claim left hanging by a previous launch. Deferred to mount because
  // accountScope is built at module load, before any store has registered itself.
  useEffect(() => {
    accountScope.refreshClaim();
  }, []);

  if (!claim) return null;

  return createPortal(
    <div style={scrim} role="dialog" aria-modal="true" aria-label="Is this your practice?">
      <div style={card}>
        <strong style={{ fontSize: "1.15rem" }}>Is this your practice?</strong>
        {/* What was found, as kinds rather than counts (claimCopy.ts): each label is
            its own text node, so the translator can match it. */}
        <p className="hint" style={{ margin: "10px 0 0" }}>
          Practice happened on this device while no one was signed in:
        </p>
        <p className="hint" style={{ margin: "6px 0 0" }}>
          {claimKinds(claim.minutes, claim.takes, claim.marked, claim.scans).map((k, i, all) => (
            <span key={k}>
              {k}
              {i < all.length - 1 ? " · " : ""}
            </span>
          ))}
        </p>
        <p className="hint" style={{ margin: "10px 0 0" }}>
          {username ? tf("Add it to @{username}?", { username }) : "Add it to your account?"}
        </p>
        <button
          className="primary"
          style={{ marginTop: 20, width: "100%" }}
          onClick={() => accountScope.resolveClaim(true)}
        >
          Yes, it&rsquo;s mine
        </button>
        <button
          className="text-btn"
          style={{ display: "block", margin: "10px auto 0" }}
          onClick={() => accountScope.resolveClaim(false)}
        >
          No, it isn&rsquo;t
        </button>
        <p className="hint" style={{ margin: "12px 0 0", fontSize: ".8rem", opacity: 0.8 }}>
          Saying no clears it from this device. It was never attached to an account,
          so it can&rsquo;t be handed to whoever did practise it.
        </p>
      </div>
    </div>,
    document.body,
  );
}

const scrim: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 1100,
  background: "rgba(0,0,0,.55)",
  display: "grid",
  placeItems: "center",
  padding: 16,
};
// Themed tokens, not a hardcoded dark hex: --surface is not defined anywhere in
// styles.css, so `var(--surface, #1c1c22)` paints a dark card in light mode while
// --text resolves to a near-black --md-on-surface. These two are defined in both.
const card: CSSProperties = {
  width: "min(420px, 100%)",
  maxHeight: "90vh",
  overflowY: "auto",
  background: "var(--md-surface-container-high)",
  color: "var(--md-on-surface)",
  borderRadius: "var(--shape-xl, 24px)",
  padding: 20,
  boxShadow: "0 12px 40px rgba(0,0,0,.4)",
};
