import type { TagLogRow } from './tag-log.js';

/** @internal */
export const MAX_GAPS = 10_000;

/**
 * What one connection's tail has delivered: the highest sequence and the sequences below it not read yet.
 * @internal
 */
export class LogCursor {
  private readonly open = new Map<number, number>();

  private dropped = 0;

  private readonly start: number;

  /** Gaps below it were opened by the first jump of a tail that started on an empty log. */
  private uncountedBelow = 0;

  constructor(private last: number) {
    this.start = last;
  }

  public get applied(): number {
    return this.last;
  }

  public gaps(): number[] {
    return [...this.open.keys()];
  }

  /** The rows not delivered before, in sequence order; a jump past the cursor opens a gap for every sequence skipped. */
  public accept(rows: readonly TagLogRow[], now: number): TagLogRow[] {
    const taken: TagLogRow[] = [];
    for (const row of [...rows].sort((a, b) => a.seq - b.seq)) {
      if (row.seq > this.last) {
        this.openGaps(row.seq, now);
        this.last = row.seq;
        taken.push(row);
      } else if (this.open.delete(row.seq)) {
        taken.push(row);
      }
    }
    return taken;
  }

  /** Gives up the gaps first missed more than `windowMs` before `now`; returns how many, with those the cap dropped since the last call. */
  public expire(now: number, windowMs: number): number {
    let given = this.dropped;
    this.dropped = 0;
    for (const [seq, since] of this.open) {
      if (now - since > windowMs) {
        this.open.delete(seq);
        if (seq >= this.uncountedBelow) given += 1;
      }
    }
    return given;
  }

  private openGaps(next: number, now: number): void {
    const first = Math.max(this.last + 1, next - MAX_GAPS);
    // A tail that started on an empty log waited for nothing before its first row: the autoincrement of a log retention
    // emptied may be millions past 0. Those gaps are read again for the window, as a late commit may be among them, but
    // not counted. A tail that started inside a log counts them, as sequences in flight at its start.
    if (this.last === this.start && this.start === 0) this.uncountedBelow = next;
    else this.dropped += first - (this.last + 1);
    for (let seq = first; seq < next; seq += 1) this.open.set(seq, now);
    // Gaps open in sequence order, so the first keys are the oldest.
    for (const seq of this.open.keys()) {
      if (this.open.size <= MAX_GAPS) break;
      this.open.delete(seq);
      if (seq >= this.uncountedBelow) this.dropped += 1;
    }
  }
}
