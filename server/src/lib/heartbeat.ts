// Item 56: whether the background work runs, for the app's own health (the self-update's check from outside).
// The scheduler beats after every round; the health route says how long ago the last one was.
let last: number | null = null;
const startedAt = Date.now();

export function beat(at: Date = new Date()): void {
  last = at.getTime();
}

export function lastBeat(): Date | null {
  return last === null ? null : new Date(last);
}

export function processStartedAt(): Date {
  return new Date(startedAt);
}
