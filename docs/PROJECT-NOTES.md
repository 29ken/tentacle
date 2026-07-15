# Project working notes

Short, dated decisions and standing policies that aren't code and don't belong in a
section's own docs. Newest first.

## Standing policies

### Build functional UI, defer cosmetic polish (2026-07-15)

The line is **functional vs cosmetic**, not "no UI":

- **Build by default:** the functional UI needed to actually *see and verify* a feature
  working — surfacing a piece's difficulty grade/band, the Student Model's estimates, a
  rendered diagnosis. If the only way to confirm an internal fix is to expose it, that
  exposure view **is** part of substantiating the feature. Ship it plain and unstyled.
- **Defer:** purely cosmetic/presentational work — gamification, colors, formatting,
  layout polish, styling, "make it pretty." That waits until features are substantiated,
  or until we explicitly ask for it.

*Why:* two developers; polishing an unproven feature is thrown away when it changes — but
we still need to *see* the internal work to validate it.

*How:* ship a plain, working view that surfaces the data; skip the visual design. Don't
refuse to build a view just because it's "UI" — ask "is this how we see the feature work?"
If yes, build it minimally.

*Consequence for the audit agenda:* items whose value is *purely* presentational
(e.g. "beginner/advanced density mode for Home", skins, color systems) stay **parked**.
A feature's functional/verification view does not.
