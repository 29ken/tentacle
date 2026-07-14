# Tentacle — the one-page bet

> **v0 draft — founder (Developer A) to finalize.** This is the single steering
> document: what the one bet is, what we are *not* doing, and the order we sell in.
> When a proposed piece of work doesn't serve the bet below, the answer is no.
> Everything here is deliberately ranked — top items outrank lower ones when time is
> scarce (it always is, with two developers).

## Mission

Be the tool that makes a string player measurably better between lessons — and the
tool their teacher trusts to assign and verify practice. Free for students, forever.

## The one bet (everything else is in service of this)

**Close the loop no one else closes: measure → diagnose → prescribe → re-measure —
for the violin, and put it in the teacher's hands.**

We already have the world's best violin *ruler* (cents-accurate, bar-by-bar,
on-device grading). The bet is to turn that ruler into a *coach*: the app notices a
weakness, prescribes the specific fix, and confirms it improved — and a teacher can
drive that loop as verified homework. That is the one thing competitors (generic
gamifiers, human-teacher marketplaces, lesson notetakers) structurally cannot copy.

## Ranked priorities — build in this order

1. **Weld the loop.** Render the diagnosis on screen; make every recommendation a
   launchable graded activity; auto-verify homework back into the Student Model.
   (Today the loop is computed but wired to nothing.)
2. **Make grading violin-correct.** Add a piece-difficulty term so skill numbers are
   comparable across repertoire; add a just/functional intonation mode so double
   stops and melodic degrees are judged the way a violinist actually plays. This is
   the credibility gate with teachers.
3. **Ship verified executable homework.** Lesson checklist → grader loop-mode →
   auto-verify → Student Model. The anti-notetaker moat; ~80% scaffolded already.
4. **Teacher Studio (self-serve, paid).** The surface a teacher uses to assign the
   above and see student progress. This is the Phase-1 product (see below).
5. **Build the violin dataset.** A versioned, labeled real-violin corpus that Dev A
   owns by construction. Compounds daily; grant- and IP-defensible.

Anything not on this list is either **frozen** (below) or a small enabling task in
service of one of the five.

## Frozen — we are NOT doing these now

Cutting scope *is* the strategy for a two-person team. Until the loop is closed and a
teacher is paying, freeze:

- Studio watch-rooms / spectating and the raw-minutes leaderboard (engagement
  theater; a loud TV can farm minutes).
- The second social layer — keep the teacher↔student (classroom) axis, freeze the
  public community feed.
- New locales beyond [FOUNDER: 1–2 you can actually validate] — the 8-language
  dictionary is a maintenance tax before product-market fit.
- Rebuilding a photo→MusicXML scanner. OMR is **parked** (see
  `docs/future/OMR.md`); the supply need is met by plain **MusicXML/`.mxl` upload**.
- Any brand-new feature that doesn't strengthen the one loop.

## Go-to-market — phases (LOCKED 2026-07-15)

**Reversed from the earlier schools-first plan.** Rationale: schools are the slowest,
most compliance-gated market (long procurement + COPPA/FERPA), and a violinist +
one engineer cannot push that pipeline fast. Teachers are self-serve, reachable by
Developer A directly, and they bring their students with them.

| Phase | Motion | Why now |
|-------|--------|---------|
| **1 — Teacher SaaS** | Self-serve paid *Teacher Studio*; students stay free. | Fastest path to a customer who pays; Dev A already has the relationships; teachers distribute to students bottom-up. |
| **2 — Schools / districts** | Site licences once VPC + FERPA + a consent ledger exist. | Bigger contracts, but gated behind compliance + long sales cycles — build the plumbing in parallel, sell it second. |
| **3 — Marketplace** | 10% commission on paid content/lessons. | Only meaningful once there's a two-sided base of teachers + students. |
| **Fuel — Grants** | Music-ed / AI grants throughout. | Real start funding, *not* the engine. Write them in parallel; don't let the schools-grant narrative re-invert the phases. |

**The tradeoff we are accepting on purpose:** teacher-first defers the
schools-and-grants story that feels most mission-aligned. We accept it because
teacher revenue funds us to *survive to* the schools phase, and students are free the
whole way regardless.

## Who owns what

- **Developer A (violinist):** market direction, teacher relationships, pedagogy
  correctness (temperament, exercise validation), the labeled dataset, music-specific
  UX, AI-output validation.
- **Developer B (engineer):** infra, backend, database, APIs, the compliance/scale
  floor (durable jobs, rate limits, VPC/consent ledger), optimization, refactors.
- **Both:** the loop-welding, AI integration, feature implementation, testing.

## How this doc is used

- New work must map to a ranked priority (1–5) or an explicit enabling task. If it
  can't, it's frozen.
- Revisit the ranking only when a priority *ships and is wired* (not half-built), or
  when a founder-level fact changes (a phase call, a market signal).
- The companion audit (2026-07-14) and its 267-item agenda are the backlog this
  vision prioritizes — not a replacement for it.
