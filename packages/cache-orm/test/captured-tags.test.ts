import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import type { RowChange } from '@spinajs/orm';
import { capturedTags } from '../src/capture-bulk.js';
import type { CapturedRows } from '../src/capture-bulk.js';
import { CacheableModels } from '../src/index.js';
import type { CacheableEntry } from '../src/index.js';
import { Customer, Invoice } from './support/models.js';

const BLIND = ['any:invoice', 'bulk:invoice'];

function entryOf(model: object): CacheableEntry {
  const entry = DI.resolve(CacheableModels).of(model);
  if (entry === undefined) throw new Error('the test model is not cacheable');
  return entry;
}

const change = (id: string, before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined): RowChange => ({ id, before, after });
const updated = (rows: RowChange[], keylessRows = 0): CapturedRows => ({ kind: 'update', rows, keylessRows, unknownKeys: false });
const deleted = (rows: RowChange[]): CapturedRows => ({ kind: 'delete', rows, keylessRows: 0, unknownKeys: false });

describe('the tags of a captured write', () => {
  it('names each row, its old and new partition, and the table', () => {
    const rows = [change('1', { Id: 1, customer_id: 1 }, { Id: 1, customer_id: 2 }), change('2', { Id: 2, customer_id: 1 }, { Id: 2, customer_id: 1 })];

    expect(capturedTags(entryOf(Invoice), updated(rows), 2)).to.deep.eq(['row:invoice:1', 'part:invoice:customer_id=1', 'part:invoice:customer_id=2', 'row:invoice:2', 'any:invoice']);
  });

  it('names the partition a deleted row was in', () => {
    expect(capturedTags(entryOf(Invoice), deleted([change('3', { Id: 3, customer_id: 2 }, undefined)]), 1)).to.deep.eq(['row:invoice:3', 'part:invoice:customer_id=2', 'any:invoice']);
  });

  it('renders keys and partition values with tagValue, never with the key text of the capture', () => {
    expect(capturedTags(entryOf(Invoice), deleted([change('5', { Id: 5n, customer_id: '7' }, undefined)]), 1)).to.deep.eq(['row:invoice:5', 'part:invoice:customer_id=7', 'any:invoice']);
    expect(capturedTags(entryOf(Invoice), deleted([change('05', { Id: '05', customer_id: 1 }, undefined)]), 1)).to.deep.eq(BLIND);
  });

  it('bumps nothing for a statement that changed no row', () => {
    expect(capturedTags(entryOf(Invoice), updated([]), 0)).to.eq(undefined);
  });

  it('bumps the whole table when a changed row may be missing from the rows read', () => {
    const one = [change('1', { Id: 1, customer_id: 1 }, { Id: 1, customer_id: 1 })];
    const moved = [change('1', { Id: 1, customer_id: 1 }, { Id: 1, customer_id: 2 }), change('2', { Id: 2, customer_id: 1 }, { Id: 2, customer_id: 3 })];

    expect(capturedTags(entryOf(Invoice), updated(one), 2), 'more rows changed than read').to.deep.eq(BLIND);
    expect(capturedTags(entryOf(Invoice), updated(moved), 1), 'more rows moved than the statement counts: a trigger, or a writer no lock stopped').to.deep.eq(BLIND);
    expect(capturedTags(entryOf(Invoice), updated([change('1', { Id: 1, customer_id: '05' }, { Id: 1, customer_id: '05' })]), 1), 'a partition value without tag text').to.deep.eq(BLIND);
    expect(capturedTags(entryOf(Invoice), updated(one), undefined), 'no RowsAffected').to.deep.eq(BLIND);
    expect(capturedTags(entryOf(Invoice), updated(one, 1), 1), 'a key without text').to.deep.eq(BLIND);
    expect(capturedTags(entryOf(Invoice), updated([change('1', { Id: 1, customer_id: 1 }, undefined)]), 1), 'an update that moved its key').to.deep.eq(BLIND);
    expect(capturedTags(entryOf(Invoice), updated([change('1', { Id: 1 }, { Id: 1 })]), 1), 'a partition column not read').to.deep.eq(BLIND);
  });

  it('names only the rows and the table for a model without partitions', () => {
    const rows = [change('1', { Id: 1 }, undefined), change('2', { Id: 2 }, undefined)];

    expect(capturedTags(entryOf(Customer), deleted(rows), 2)).to.deep.eq(['row:customer:1', 'row:customer:2', 'any:customer']);
  });

  it('compares a delete with the rows gone after it, so a deleted row the capture did not read is seen', () => {
    const rows = [change('1', { Id: 1, customer_id: 1 }, undefined), change('2', { Id: 2, customer_id: 1 }, { Id: 2, customer_id: 1 })];

    expect(capturedTags(entryOf(Invoice), deleted(rows), 1), 'a delete narrower than the keys read').to.deep.eq(['row:invoice:1', 'part:invoice:customer_id=1', 'row:invoice:2', 'any:invoice']);
    expect(capturedTags(entryOf(Invoice), deleted(rows), 2), 'two rows deleted, one of them not read').to.deep.eq(BLIND);
  });

  it('names every row read when an update changed fewer of them, as the capture confines it to the rows it read', () => {
    const two = [change('1', { Id: 1, customer_id: 1 }, { Id: 1, customer_id: 1 }), change('2', { Id: 2, customer_id: 1 }, { Id: 2, customer_id: 1 })];
    const named = ['row:invoice:1', 'part:invoice:customer_id=1', 'row:invoice:2', 'any:invoice'];

    expect(capturedTags(entryOf(Invoice), updated(two), 1), 'a condition added after the key select left one row alone').to.deep.eq(named);
    expect(capturedTags(entryOf(Invoice), updated(two), 2), 'both rows matched, no read value moved').to.deep.eq(named);
  });
});
