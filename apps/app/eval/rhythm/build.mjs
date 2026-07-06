// Bundle the TS harness via esbuild's JS API (bare `npx esbuild` mangles the
// cwd inside npm workspaces; Node's import resolution finds the repo's esbuild
// by walking up — works from worktrees too).
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
await build({
  entryPoints: [here("./run.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: here("./.build/run.mjs"),
  logLevel: "warning",
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
