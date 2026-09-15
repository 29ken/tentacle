import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useMarksFullscreenReader } from "../state/useFullscreenReader.ts";
import { SheetToolButtons, SheetToolWindows, useSheetTools } from "./reader/sheetTools.tsx";
import { Capacitor } from "@capacitor/core";
import { useBackButton } from "../ui/hardwareBack.ts";
import { useModalDialog } from "../ui/useFocusTrap.ts";
import { WEBVIEW_UPDATE_URL, canFrameThirdParty, frameShowsPdf } from "./frameSafety.ts";
import { useTf } from "../i18n.ts";

/**
 * An external score (an IMSLP scan) read INSIDE the app.
 *
 * IMSLP is ~700K public-domain works, but they're PDF scans rather than notation, so there's
 * nothing to render on a staff, nothing to play and nothing to grade. Until now that meant a
 * dead end: a link that threw you out of the app into Safari.
 *
 * So we host IMSLP's own page in a full-screen frame instead. Deliberately THEIR page, not a
 * PDF we fetched ourselves: IMSLP puts every download behind a disclaimer page, and the direct
 * file URL just returns that page. Reaching around it to grab the PDF would mean scraping past
 * a gate they put up on purpose and serving their bandwidth as our own — so we don't. You get
 * the score in the app; they get the visit they asked for.
 *
 * There is deliberately no "open in browser" link anywhere on this screen. On Android a link
 * to imslp.org does not open a browser: Capacitor's allowNavigation list (capacitor.config.ts)
 * grants that host main-frame rights, so the anchor loads the wiki page in the app's own
 * WebView with the native bridge attached. Every hand-off to a browser here is therefore a
 * COPY of the address, never an anchor to it (library/frameSafety.ts): the branch for a
 * WebView too old to frame anything safely, which links only to the Play Store — a host off
 * that list — and, on every Android, the framed reader itself, because the frame there can
 * show the work page and the disclaimer but not the PDF at the end of them
 * (`frameShowsPdf`). WKWebView renders the PDF inline, so iOS needs neither.
 */
interface ExternalScoreViewProps {
  url: string;
  title: string;
  /** Where the score came from, for the labels ("IMSLP"). */
  source: string;
  onClose: () => void;
}

export function ExternalScoreView({ url, title, source, onClose }: ExternalScoreViewProps) {
  const tf = useTf();
  // Tell the app shell it is covered, so the studio's practice clock can follow
  // you in here — the bars it normally speaks through are all underneath us.
  useMarksFullscreenReader();
  // The same floating tuner / metronome the app's own readers carry. A scan hosted on someone
  // else's page is still sheet music you play from, so the tools that belong beside sheet music
  // belong here too — and this is the one reader whose page we cannot annotate or record against,
  // so they are the only practice controls it can offer at all.
  const tools = useSheetTools();
  const [loading, setLoading] = useState(true);
  // Bumping this re-mounts the frame, which is the only way back to the work page: the frame
  // is cross-origin, so we can't reach into its history to go back a step.
  const [visit, setVisit] = useState(0);
  const label = source.toUpperCase();
  // An Android WebView old enough to use the legacy bridge would hand this frame the
  // app's native plugins (library/frameSafety.ts). Then there is no frame: a note, the
  // page's address to copy into a browser (which has no bridge to hand over), and a
  // link to the WebView update.
  const safe = canFrameThirdParty(Capacitor.getPlatform(), navigator.userAgent);
  // …and even a frame that is safe to show cannot show the scan on Android (frameSafety.ts):
  // the disclaimer → file flow dead-ends there unless the address can leave the app.
  const pdfInFrame = frameShowsPdf(Capacitor.getPlatform());
  const [copied, setCopied] = useState(false);
  const copyLink = () => {
    // The address is printed underneath as well, so a WebView with no clipboard API still
    // leaves the player something to long-press and select.
    void navigator.clipboard?.writeText(url).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };

  // Android Back closes it, like Escape and the ✕ (ui/hardwareBack).
  useBackButton(onClose);

  // Announced as a modal dialog, like every other full-screen surface portalled to the body:
  // without it the library detail underneath stays in the accessibility tree, and a
  // VoiceOver swipe past the last control here lands on a covered control and activates it.
  const rootRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useModalDialog(rootRef, closeRef);

  // Escape closes it, like every other full-screen surface in the app.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div ref={rootRef} style={overlayStyle} role="dialog" aria-modal="true" aria-label={title}>
      <div style={barStyle}>
        <button ref={closeRef} className="text-btn" onClick={onClose} aria-label="Close">
          ✕
        </button>
        <span style={titleStyle}>{title}</span>
        <SheetToolButtons tools={tools} btnStyle={toolBtnStyle} />
        <button
          className="text-btn"
          onClick={() => {
            setLoading(true);
            setVisit((v) => v + 1);
          }}
          aria-label={tf("Back to the {source} page", { source: label })}
        >
          ↺
        </button>
      </div>

      {!safe ? (
        <div className="omr-status" style={statusStyle}>
          <p>{tf("This version of Android System WebView is too old to open {source} safely inside Tentacle.", { source: label })}</p>
          <p>Update Android System WebView from the Play Store, or copy the link and paste it into your browser.</p>
          {/* The Play Store is off Capacitor's allowNavigation list, so this one link really
              does leave the app. The IMSLP address is deliberately NOT a link: imslp.org IS on
              that list, so an anchor to it would load the wiki page in the app's own main
              frame with the native bridge attached — the exact thing this branch exists to
              refuse (library/frameSafety.ts, IN_WEBVIEW_HOSTS). Copying is the only safe hand-off. */}
          <a className="primary" href={WEBVIEW_UPDATE_URL} target="_blank" rel="noopener noreferrer">
            Update Android System WebView
          </a>
          <p>
            <button className="text-btn" onClick={copyLink}>
              {copied ? "Link copied" : "Copy the link"}
            </button>
          </p>
          <p style={addressStyle}>{url}</p>
        </div>
      ) : (
        <>
          {!pdfInFrame && (
            // The way out for Android, where the frame stops at the disclaimer: the address,
            // copied for a browser. A button and not a link, for the reason the header gives.
            <div style={handOffStyle}>
              <span style={handOffTextStyle}>
                The scan itself won’t open here on Android — copy the link and open it in your browser.
              </span>
              <button className="text-btn" onClick={copyLink} style={handOffBtnStyle}>
                {copied ? "Link copied" : "Copy the link"}
              </button>
            </div>
          )}

          {loading && (
            <div className="omr-status" style={statusStyle}>
              <span className="spinner" /> Loading {label}…
            </div>
          )}

          <iframe
            key={visit}
            src={url}
            title={title}
            style={frameStyle}
            onLoad={() => setLoading(false)}
            // A third-party page, given no more of the app than it needs to render itself.
            // Note what is NOT here: `allow-popups`. A popup is a new window, and on iOS a new
            // window is Safari — which is the one thing this screen exists to avoid. Downloads
            // stay allowed so the scan itself can open in the frame — on iOS; Android's frame
            // cannot show it at all (`frameShowsPdf`), hence the strip above.
            sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"
            referrerPolicy="no-referrer-when-downgrade"
          />
        </>
      )}

      {/* Outside the frame, so a cross-origin page can neither see them nor be covered by
          anything it could reach into. */}
      <SheetToolWindows tools={tools} />
    </div>,
    document.body,
  );
}

const overlayStyle: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 1000,
  background: "#fff",
  display: "flex",
  flexDirection: "column",
  paddingTop: "env(safe-area-inset-top, 0px)",
  paddingBottom: "env(safe-area-inset-bottom, 0px)",
};

const barStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "6px 10px",
  borderBottom: "1px solid #0002",
  background: "#fff",
  color: "#111",
};

/** The tuner / metronome buttons, dressed for THIS bar — which is white, unlike the app's own
 *  readers. Same idiom inverted: pressed = filled, so "on" reads the same in both. */
const toolBtnStyle = (on: boolean): CSSProperties => ({
  height: 36,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 999,
  border: "none",
  background: on ? "#111" : "transparent",
  color: on ? "#fff" : "#111",
  cursor: "pointer",
  flex: "0 0 auto",
});

const titleStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  fontWeight: 600,
  fontSize: "0.9rem",
  color: "#111",
};

const statusStyle: CSSProperties = {
  position: "absolute",
  top: "50%",
  left: "50%",
  transform: "translate(-50%, -50%)",
};

/** The Android hand-off strip under the bar: a sentence and the copy button, on the bar's
 *  white so it reads as part of the chrome rather than of the page framed below it. */
const handOffStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "6px 10px",
  borderBottom: "1px solid #0002",
  background: "#fff",
  color: "#111",
};

const handOffTextStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  fontSize: "0.8rem",
  opacity: 0.8,
};

const handOffBtnStyle: CSSProperties = {
  flex: "0 0 auto",
  whiteSpace: "nowrap",
};

/** The page's address, printed rather than linked, so it can be selected by hand. */
const addressStyle: CSSProperties = {
  fontSize: "0.8rem",
  wordBreak: "break-all",
  userSelect: "text",
  WebkitUserSelect: "text",
  opacity: 0.7,
};

const frameStyle: CSSProperties = {
  flex: 1,
  width: "100%",
  border: "none",
  background: "#fff",
};
