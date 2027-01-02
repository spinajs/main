import type { MemoryTx } from '@spinajs/authz';

import { cursorWithOffset, decodeCursor, encodeCursor, invalidCursor } from '../../stores/cursor.js';
import type { ListResult, Page } from '../ports.js';

interface Entry<T> {
  readonly seq: number;
  readonly row: T;
}

/**
 * The rows of one memory admin store, by id and in listing order. A row keeps its sequence number until it is
 * deleted; a cursor names that number, not an index, so it survives deletes and inserts.
 */
export class MemoryRows<T extends object> {
  // The insertion order of the map is the order of the sequence numbers.
  private entries = new Map<string, Entry<T>>();
  private lastSeq = 0;
  private revision = 0;

  get(id: string): T | undefined {
    return this.entries.get(id)?.row;
  }

  all(): T[] {
    return [...this.entries.values()].map((e) => e.row);
  }

  version(): string {
    return String(this.revision);
  }

  /** Sets the row, or deletes it when `row` is undefined. Without `undo` no rollback takes the write back. */
  write(id: string, row: T | undefined, undo?: MemoryTx): void {
    const before = this.entries.get(id);
    undo?.onRollback(() => {
      this.put(id, before);
      if (before) this.entries = new Map([...this.entries].sort(([, a], [, b]) => a.seq - b.seq));
    });
    this.put(id, row && { seq: before?.seq ?? ++this.lastSeq, row });
  }

  /** The matching rows as `view` shows them. A page with an offset gets no `next`, as in the DB stores. */
  page<V>(matches: (row: T) => boolean, view: (row: T) => V, page: Page | undefined, where: string): ListResult<V> {
    const found = [...this.entries].filter(([, e]) => matches(e.row));
    const total = found.length;
    if (!page) return { items: found.map(([, e]) => view(e.row)), total };
    if (page.after !== undefined && page.offset > 0) throw cursorWithOffset(where);
    const after = page.after === undefined ? 0 : seqOf(page.after, where);
    const rest = found.filter(([, e]) => e.seq > after);
    const end = page.offset + page.limit;
    const slice = rest.slice(page.offset, end);
    const last = slice.at(-1);
    return { items: slice.map(([, e]) => view(e.row)), total, ...(rest.length > end && page.offset === 0 && last ? { next: encodeCursor(String(last[1].seq), last[0]) } : {}) };
  }

  private put(id: string, entry: Entry<T> | undefined): void {
    if (entry) this.entries.set(id, entry);
    else this.entries.delete(id);
    // Also on a rollback, never back to an old value: a reader that saw the rolled back write must see a change again.
    this.revision++;
  }
}

function seqOf(cursor: string, where: string): number {
  const [seq] = decodeCursor(cursor, 2, where);
  if (!/^\d+$/.test(seq)) throw invalidCursor(where);
  return Number(seq);
}
