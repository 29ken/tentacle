/**
 * The amounts the testing dial can set the purse to: nothing, one draw, the bundle
 * of five, and enough for forty draws. Read from the purse's own prices rather than
 * written as numbers, because the numbers went stale once already — the dial kept
 * offering the old price of a draw after the draw was repriced, so "one draw" left
 * the Hatchery's draw button disabled and a tester concluding the door was broken.
 */
import { MULTI_COST, PULL_COST } from "../skins/deep/glimmers.ts";

export const GLIMMER_PRESETS: readonly number[] = [0, PULL_COST, MULTI_COST, 40 * PULL_COST];
