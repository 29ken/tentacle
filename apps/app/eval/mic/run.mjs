#!/usr/bin/env node
// In-browser mic-hook probe driver — see probe.tsx for what it checks and why.
//
//   node apps/app/eval/mic/run.mjs           # human-readable
//   node apps/app/eval/mic/run.mjs --json    # machine-readable
//
// Bundles probe.tsx (React + the real usePitch) with esbuild, serves it beside the
// app's public/ (the hook loads /worklets/pitch-processor.js by absolute path, so a
// blank page will not do), and drives it in a real Chromium with a fake microphone.
// playwright's chromium when its browser cache is installed, else the system Chrome
// (channel "chrome" — what infra/runner/setup.sh guarantees on the CI runner). Exits 1
// when any scenario fails.
import { build } from "esbuild";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const dir = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(dir, "..", "..");
const pub = path.join(app, "public");

// Vite lets a module import an asset's URL, or its text, with a query on the specifier
// (`pdf.worker.min.mjs?url` in library/pdfjs.ts). esbuild has no idea what that means.
// The probe never touches a worker or an asset — the hooks under test reach these
// modules through the account scope's sign-out flush, not to use them — so each such
// import becomes an empty string, the same stand-in the sprite loaders above give.
const viteQueryImports = {
  name: "vite-query-imports",
  setup(b) {
    b.onResolve({ filter: /\?(url|raw|inline|worker)$/ }, (args) => ({ path: args.path, namespace: "vite-query" }));
    b.onLoad({ filter: /.*/, namespace: "vite-query" }, () => ({ contents: 'export default "";', loader: "js" }));
  },
};

const { outputFiles } = await build({
  entryPoints: [path.join(dir, "probe.tsx")],
  plugins: [viteQueryImports],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "MicProbe",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  // The hooks under test reach, through the practice sync and the account scope, into
  // the skin state that imports Inky's sprite files. Vite serves those as URLs; esbuild
  // needs telling. Nothing in the probe ever draws one, so an empty module is the
  // honest stand-in — a data URL would embed a megabyte of pixels nobody looks at.
  loader: { ".webp": "empty", ".png": "empty", ".svg": "empty", ".jpg": "empty", ".woff2": "empty" },
  define: {
    "process.env.NODE_ENV": '"production"',
    // Vite's env object, which useLiveScore's API client reads at module load. Nothing
    // here is ever fetched: the run never reaches the server.
    "import.meta.env": JSON.stringify({ VITE_API_BASE_URL: "http://127.0.0.1:9", DEV: false, PROD: true, MODE: "production" }),
  },
  logLevel: "silent",
});
const js = outputFiles[0].text;

const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".wasm": "application/wasm" };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><meta charset=utf-8><title>mic probe</title><script src=/probe.js></script>");
    return;
  }
  if (url.pathname === "/probe.js") {
    res.writeHead(200, { "content-type": "text/javascript" });
    res.end(js);
    return;
  }
  const file = path.join(pub, path.normalize(url.pathname));
  if (!file.startsWith(pub) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

// A fake capture device that produces audio, no permission prompt, and an
// AudioContext that may start without a gesture — the three things a headless
// browser needs before a mic hook can behave like it does on a phone.
const args = [
  "--use-fake-device-for-media-stream",
  "--use-fake-ui-for-media-stream",
  "--autoplay-policy=no-user-gesture-required",
];
async function launch() {
  try {
    return await chromium.launch({ args });
  } catch {
    return await chromium.launch({ channel: "chrome", args });
  }
}

const browser = await launch();
let out;
try {
  const context = await browser.newContext({ permissions: ["microphone"] });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on("pageerror", (e) => consoleErrors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  await page.goto(origin, { waitUntil: "load" });
  const loaded = await page.evaluate(() => typeof MicProbe !== "undefined");
  if (!loaded) {
    console.error("the probe bundle did not load:\n  " + (consoleErrors.join("\n  ") || "(no error captured)"));
    process.exit(1);
  }
  out = await page.evaluate(() => MicProbe.run());
  out.pageErrors = consoleErrors;
} finally {
  await browser.close();
  server.close();
}

const failed = out.results.filter((r) => !r.ok);
if (process.argv.includes("--json")) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(`mic probe — ${out.userAgent}\n`);
  for (const r of out.results) console.log(`  ${r.ok ? "ok  " : "FAIL"} ${r.name.padEnd(6)} ${String(r.ms).padStart(5)}ms  ${r.detail}`);
  if (out.pageErrors.length) console.log(`\n  page errors:\n    ${out.pageErrors.join("\n    ")}`);
}
if (failed.length) {
  console.error(`\nFAIL — ${failed.length} mic scenario(s) failed.`);
  process.exitCode = 1;
} else {
  console.error("\nPASS — the mic opens, revives when its track dies, and heals a wedged resume.");
}
