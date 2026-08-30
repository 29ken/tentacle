/**
 * DEV HARNESS ONLY — build a scan-like, image-only PDF in the browser.
 *
 * Each page is one full-page DCTDecode (JPEG) image drawn from a canvas of staves, which is
 * what an IMSLP scan actually is: no text, no vectors, one big picture per page. That shape
 * matters — it is the only one that exercises pdf.js's image path, the ~5MP canvas sizing and
 * the JPEG re-encode the reader's cache is built around.
 */

const enc = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
};

/** One page of "music": staves, a title, and a big page number so a screenshot names itself. */
async function pageJpeg(n: number, w: number, h: number): Promise<Uint8Array> {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("no 2d context");
  ctx.fillStyle = "#fdfcf7";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#111";
  ctx.font = `${Math.round(h * 0.05)}px serif`;
  ctx.textAlign = "center";
  ctx.fillText(`PAGE ${n}`, w / 2, h * 0.09);
  ctx.strokeStyle = "#111";
  ctx.lineWidth = Math.max(1, Math.round(h / 900));
  const systems = 10;
  for (let s = 0; s < systems; s++) {
    const top = h * (0.14 + s * 0.083);
    const gap = h * 0.009;
    for (let line = 0; line < 5; line++) {
      const y = top + line * gap;
      ctx.beginPath();
      ctx.moveTo(w * 0.08, y);
      ctx.lineTo(w * 0.92, y);
      ctx.stroke();
    }
    // noteheads, so the page has ink beyond the ruling and a thumbnail is recognisable
    for (let i = 0; i < 22; i++) {
      const x = w * 0.1 + (i * w * 0.82) / 22;
      const y = top + ((i + s + n) % 9) * (gap / 2);
      ctx.beginPath();
      ctx.ellipse(x, y, gap * 0.55, gap * 0.42, -0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x + gap * 0.5, y);
      ctx.lineTo(x + gap * 0.5, y - gap * 3);
      ctx.stroke();
    }
  }
  // A page-identity tally along the bottom margin: `n` heavy squares. The staves and noteheads
  // above are near-identical from page to page (that is the point — a scan's pages look alike),
  // which makes "which page is this picture?" unanswerable from a downscaled fingerprint. The
  // probes that re-arrange pages need exactly that answer, on PIXELS, so each page carries an
  // unmistakable one where no music is: a 24-wide fingerprint's bottom rows read the count.
  ctx.fillStyle = "#111";
  const side = w * 0.06;
  for (let i = 0; i < n; i++) ctx.fillRect(w * 0.08 + i * side * 1.6, h * 0.94, side, side);
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.85));
  if (!blob) throw new Error("jpeg encode failed");
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * A `pages`-page PDF, each page a single full-bleed JPEG.
 * `px` is the image's long edge — 1700 is roughly a 200-dpi letter scan.
 */
export async function makeScanPdf(pages: number, px = 1700): Promise<Uint8Array> {
  const iw = Math.round(px / Math.SQRT2);
  const ih = px;
  const pw = 612;
  const ph = Math.round((612 * ih) / iw);

  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let len = 0;
  const push = (bytes: Uint8Array): void => {
    chunks.push(bytes);
    len += bytes.length;
  };
  const obj = (id: number, body: string, stream?: Uint8Array): void => {
    offsets[id] = len;
    push(enc(`${id} 0 obj\n${body}\n`));
    if (stream) {
      push(enc("stream\n"));
      push(stream);
      push(enc("\nendstream\n"));
    }
    push(enc("endobj\n"));
  };

  push(enc("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"));

  // 1 = catalog, 2 = pages; then per page: page, contents, image
  const pageIds: number[] = [];
  for (let i = 0; i < pages; i++) pageIds.push(3 + i * 3);
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] /Count ${pages} >>`);

  for (let i = 0; i < pages; i++) {
    const pageId = pageIds[i];
    const contentId = pageId + 1;
    const imgId = pageId + 2;
    obj(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] ` +
        `/Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    const content = enc(`q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`);
    obj(contentId, `<< /Length ${content.length} >>`, content);
    const jpeg = await pageJpeg(i + 1, iw, ih);
    obj(
      imgId,
      `<< /Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`,
      jpeg,
    );
  }

  const xrefAt = len;
  const count = 3 + (pages - 1) * 3 + 2; // highest object id
  let xref = `xref\n0 ${count + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= count; id++) {
    xref += `${String(offsets[id] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${count + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  push(enc(xref));

  const out = new Uint8Array(len);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
