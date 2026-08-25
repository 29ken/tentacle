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
 * The two plugins with no rules enabled are REGISTERED, not used: source files carry
 * `eslint-disable` comments naming their rules, and eslint 9 treats a disable comment
 * for an unknown rule as an error. Registering them keeps those comments resolvable
 * without enabling any of their rules or editing a line of app code.
 */
import js from "@eslint/js";
import jsxA11y from "eslint-plugin-jsx-a11y";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default [
  {
    ignores: ["**/dist/**", "**/node_modules/**", "**/ios/**", "**/android/**", "**/*.d.ts"],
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
      "jsx-a11y": jsxA11y,
      "@typescript-eslint": tseslint.plugin,
      js,
    },
    rules: { "react-hooks/rules-of-hooks": "error" },
  },
];
