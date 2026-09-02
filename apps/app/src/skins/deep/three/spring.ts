/**
 * A camera that never overshoots reads as animated; a real one has mass and
 * corrects past where it's going. This is a plain underdamped spring-damper
 * — cheaper than it sounds (one multiply-add for velocity, one for position)
 * — used in place of the critically-damped `ease()` wherever a move should
 * carry weight: the dolly and the roll, not the brightness or scale values,
 * where an overshoot would read as flicker rather than momentum.
 *
 * `kick` is how anticipation is built on top of it for free: nudge the
 * velocity backward the instant a big move is asked for, and the spring's
 * own dynamics produce the "dips back, then commits" shape — no separate
 * anticipation keyframe to author or desync from a retimed move.
 */
export class Spring {
  value: number;
  velocity = 0;

  constructor(value: number) {
    this.value = value;
  }

  update(target: number, dt: number, stiffness = 90, damping = 12): number {
    const accel = stiffness * (target - this.value) - damping * this.velocity;
    this.velocity += accel * dt;
    this.value += this.velocity * dt;
    return this.value;
  }

  kick(amount: number): void {
    this.velocity += amount;
  }
}
