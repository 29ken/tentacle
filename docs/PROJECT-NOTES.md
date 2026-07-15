# Project working notes

Short, dated decisions and standing policies that aren't code and don't belong in a
section's own docs. Newest first.

## Standing policies

### UI/UX work is deferred until features are substantiated (2026-07-15)

**Do not build or polish UI/UX until the underlying feature is substantiated** (its
logic/algorithm/data is designed, proven, and — where relevant — validated). Applies
to *all* surfaces (Home density modes, onboarding visuals, dashboards, skins), not any
single item. Build the engine first; dress it later.

**Exception:** when we explicitly ask for UI/UX work on a specific thing, do that.

*Why:* two developers; visual work on an unproven feature is thrown away when the
feature changes. Substantiate → then surface.

*Consequence for the audit agenda:* items whose value is purely presentational
(e.g. "beginner/advanced density mode for Home") are **parked** behind the feature
work that justifies them. A feature's *minimal* wiring to be testable is not "UI/UX"
and is fine to build.
