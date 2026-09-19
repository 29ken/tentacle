/**
 * ONE rule: react-hooks/rules-of-hooks.
 *
 * Not a style pass. A hook called after an early return is a *crash*: React counts
 * hooks per render, so the render that takes the early path throws "Rendered fewer
 * hooks than expected", and this app's root ErrorBoundary turns that into the whole
 * screen being replaced. It shipped exactly once (the onboarding skill-check CTA,
 * fixed in #801) and was invisible to typecheck, to vitest and to manual testing —
 * the crash only fires on the state change, and one launch path avoided it. This is
 * the cheapest instrument that would have caught it, and it stays green today.
 *
 * Deliberately nothing else. Turning on a general lint over a codebase this size is a
 * separate, opinionated project; every additional rule is a decision about existing
 * code rather than a guard against a known crash.
 *
 * The plugin with no rules enabled is REGISTERED, not used: source files carry
 * `eslint-disable` comments naming its rules, and eslint treats a disable comment
 * for an unknown rule as an error. Registering it keeps those comments resolvable
 * without enabling any of its rules or editing a line of app code.
 *
 * eslint-plugin-jsx-a11y used to be registered the same way, for a single
 * `media-has-caption` disable that has since been removed. It was dropped because
 * its peer range stops at eslint 9 and it was the only package holding the lint
 * on that major; it can return, with rules, once a release declares eslint ^10.
 * This project's accessibility rules live in apps/app/src/ui/a11y.test.ts, which
 * counts its three rules out of the source with a per-section ceiling that may
 * only fall, so nothing was lost with it.
 */
import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default [
  {
    // `.venv/**` is not decoration: a Python virtualenv lives inside apps/server,
    // and site-packages ships JavaScript (matplotlib's web backend, for one).
    // Without this, `npm run lint` walks into it and reports on third-party files
    // nobody here can edit — today a harmless unused-directive warning, but a
    // future package shipping JS that trips an enabled rule would fail the lint
    // step over a file that is not even part of this repo.
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/.venv/**",
      "**/ios/**",
      "**/android/**",
      "**/*.d.ts",
    ],
  },
  {
    files: ["apps/app/src/**/*.{ts,tsx}"],
    // The repo's existing `eslint-disable` comments target rules this config leaves
    // off; without this they'd all report as unused directives.
    linterOptions: { reportUnusedDisableDirectives: "off" },
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true }, sourceType: "module" },
    },
    plugins: {
      "react-hooks": reactHooks,
      "@typescript-eslint": tseslint.plugin,
      js,
    },
    rules: { "react-hooks/rules-of-hooks": "error" },
  },
];
