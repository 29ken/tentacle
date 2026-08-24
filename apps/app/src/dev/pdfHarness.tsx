/**
 * DEV HARNESS ONLY — mount the real `PdfReader` over a generated scan, with no app around it.
 *
 * There is no jsdom in this project, so the reader's behaviour (render queue, disk cache,
 * thumbnail strip) can only be observed in a real engine. This entry serves exactly that:
 * `/pdf-harness.html` builds a scan-like PDF, pins it where `useImports` looks, and mounts the
 * reader full-screen. Drive it with playwright (webkit is the phone's engine).
 */
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import { PdfReader } from "../library/PdfReader.tsx";
import { releaseReaderDoc } from "../state/useReaderSession.ts";
import { useImports } from "../state/useImports.ts";
import { makeScanPdf } from "./scanPdf.ts";
import { makeRealScanPdf } from "./realScanPdf.ts";
import "../styles.css";

const params = new URLSearchParams(location.search);
const PAGES = Number(params.get("pages") ?? 12);
const PX = Number(params.get("px") ?? 1700);
const IMPORT_ID = params.get("id") ?? "harness-scan";
/** ?real=1 builds the PDF through the production save path instead of the fake. */
const REAL = params.get("real") === "1";

declare global {
  interface Window {
    __harness?: { ready: boolean; bytes: number; log: string[] };
    /**
     * Open the score again the way a fresh launch does — WITHOUT reloading the page.
     *
     * The distinction matters for anything about the durable page cache. A reload in a
     * playwright context throws Cache Storage away, so "open it a second time" through the
     * browser is really a first open with an empty cache and proves nothing about what was
     * stored. This instead drops the in-memory session (the decoded document and every page
     * blob it is holding) and remounts the reader over the SAME storage — which is exactly
     * what the app comes back to after the web content process has been killed.
     */
    __coldOpen?: () => void;
  }
}
window.__harness = { ready: false, bytes: 0, log: [] };

function Harness() {
  const [ready, setReady] = useState(false);
  // Bumped by `__coldOpen`; keying the reader on it forces a real unmount/remount.
  const [open, setOpen] = useState(0);
  useEffect(() => {
    window.__coldOpen = () => {
      releaseReaderDoc(IMPORT_ID);
      setOpen((o) => o + 1);
    };
    return () => {
      delete window.__coldOpen;
    };
  }, []);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const bytes = REAL ? (await makeRealScanPdf(PAGES)).bytes : await makeScanPdf(PAGES, PX);
      if (!alive) return;
      // Stand in for the pinned file: the reader only ever asks the store for raw bytes.
      useImports.setState({
        list: [
          {
            id: IMPORT_ID,
            title: "Harness Scan",
            kind: "pdf",
            pageCount: PAGES,
            addedAt: Date.now(),
          } as never,
        ],
        readBytes: async (id: string) => (id === IMPORT_ID ? bytes : null),
      } as never);
      window.__harness = { ready: true, bytes: bytes.length, log: [] };
      setReady(true);
    })();
    return () => {
      alive = false;
    };
  }, []);
  if (!ready) return <div style={{ color: "#fff", padding: 24 }}>building scan…</div>;
  return (
    <PdfReader key={open} importId={IMPORT_ID} title="Harness Scan" onClose={() => {}} />
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
);
