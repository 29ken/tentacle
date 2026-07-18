/**
 * Stage pdf.js's WASM decoders as static assets before a build/dev run.
 *
 * pdf.js decodes JPEG2000 (openjpeg) and JBIG2 images in WebAssembly, and it fetches
 * those modules AT RUNTIME from `wasmUrl` BY EXACT FILENAME. Almost every IMSLP scan is
 * JPEG2000, so without them a scan renders as a blank white page: the decoder never
 * loads, the image never becomes ready, and pdf.js only logs "Dependent image isn't
 * ready yet" — no exception, nothing on screen.
 *
 * They can't go through Vite's normal asset pipeline (`?url`), because that renames
 * files with a content hash and pdf.js would request the unhashed name. Copying them
 * into `public/` preserves the names verbatim. Copied from node_modules at build time
 * rather than committed, so they can never drift from the installed pdfjs-dist.
 */
import { cp, mkdir, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, "..");
const require = createRequire(import.meta.url);

// Resolve through the package itself so this follows npm's hoisting instead of
// assuming node_modules sits in any particular directory.
const pdfjsRoot = dirname(require.resolve("pdfjs-dist/package.json"));
const src = resolve(pdfjsRoot, "wasm");
const dest = resolve(appRoot, "public/pdfjs/wasm");

await mkdir(dest, { recursive: true });
await cp(src, dest, { recursive: true });
const names = (await readdir(dest)).filter((f) => f.endsWith(".wasm"));
console.log(`[pdfjs] staged ${names.length} wasm decoders -> public/pdfjs/wasm (${names.join(", ")})`);
