// An empty stand-in for `gl` (headless-gl), the native WebGL binding that
// opensheetmusicdisplay declares as an OPTIONAL dependency for its server-side
// canvas backend. This app never takes that path: it renders scores in a browser
// or WebView, where the platform supplies WebGL, and OSMD only touches `gl` when
// it is asked to draw into a node-canvas — nothing here does.
//
// Left to npm, the real package brings node-gyp, prebuild-install and a compiled
// binary along, and runs its install script on every `npm ci` — on a self-hosted
// runner, as the account that owns the machine, for a module the build never
// loads (docs/self-hosted-runner.md, "Trust boundary"). The root package.json's
// `overrides` points OSMD's `gl` at this directory instead, so the lockfile
// carries no install script for it. Every future OSMD bump must keep that
// override; tests/test_ci_workflow.py fails if the lock ever resolves `gl` to
// the real thing again.
//
// `null` rather than a throwing proxy on purpose: OSMD guards its optional
// require, and an absent backend is exactly what "not installed" looks like.
module.exports = null;
