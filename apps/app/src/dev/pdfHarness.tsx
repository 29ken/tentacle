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
import { useImports } from "../state/useImports.ts";
import { makeScanPdf } from "./scanPdf.ts";
import "../styles.css";

const params = new URLSearchParams(location.search);
const PAGES = Number(params.get("pages") ?? 12);
const PX = Number(params.get("px") ?? 1700);
const IMPORT_ID = params.get("id") ?? "harness-scan";

declare global {
  interface Window {
    __harness?: { ready: boolean; bytes: number; log: string[] };
  }
}
window.__harness = { ready: false, bytes: 0, log: [] };

function Harness() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const bytes = await makeScanPdf(PAGES, PX);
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
  return <PdfReader importId={IMPORT_ID} title="Harness Scan" onClose={() => {}} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
);
