/**
 * The two documents every consent checkbox names, as documents you can actually
 * read before ticking it.
 *
 * Three gates ask for agreement to "the Terms of Use and Privacy Policy" — the
 * sign-up form, the birth-year step after a Google sign-in, and the retro age
 * gate — and until now all three said it in plain, unclickable text. Consent to
 * a document nobody can open is not consent, least of all a child's.
 *
 * The links sit BESIDE the sentence rather than inside it on purpose: the DOM
 * translator matches whole text nodes (see i18n.ts), so anchoring the two names
 * in place would split that node and drop the sentence's eight translations.
 *
 * Both are real <a href> with target="_blank", the same shape SupportNote uses,
 * so Capacitor hands them to the system browser instead of a web view.
 *
 * The pages themselves live in `apps/site/` (privacy.html, terms.html) and are
 * only reachable once that folder is published — see `apps/site/DEPLOY.md` and
 * the release checklist. legalLinks.test.ts keeps the paths and the files in step.
 */
export const PRIVACY_URL = "https://jointentacle.com/privacy.html";
export const TERMS_URL = "https://jointentacle.com/terms.html";

/** Both documents on one quiet line, indented under the checkbox's sentence —
 *  and, in Settings' Privacy panel, under the row that names them, so they stay
 *  reachable long after the gate that asked. */
export function LegalLinks() {
  return (
    <p className="hint-inline" style={{ margin: "-4px 0 0 26px" }}>
      <a href={TERMS_URL} target="_blank" rel="noreferrer">
        Terms of Use
      </a>
      {" · "}
      <a href={PRIVACY_URL} target="_blank" rel="noreferrer">
        Privacy Policy
      </a>
    </p>
  );
}
