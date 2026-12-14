# Skip finished steps when a row runs again

A job that failed in its last step should not repeat the expensive steps before it. Record each step's result in a journal table, and on the next attempt let `buildReplayMap` hand back the results of the steps that already completed, so only the rest runs. The same map can start a run again from a chosen step.

## When to use

- A row's work has phases (select, render, upload) and a retry after a crash or an error must not redo the finished ones.
- An operator wants to rerun a job "from the upload step on" after fixing the cause.
- You build your own runner on your own tables and need the replay rules the workflow engine uses.

For most jobs a ready runner is enough: `ctx.step()` in a [scheduler task with `resumable: true`](../../scheduler/recipes/02-retry-and-resume.md) or in a [workflow](../../workflow/01-steps-and-replay.md) journals and replays steps for you.

## What you need

- Packages: `@spinajs/durable`, `@spinajs/orm` and a driver
- A claimed row and an attempt number, as in [Process each row on one replica with a fenced lease](01-claim-a-row-on-one-replica.md) and [Retry a failed row later with backoff](03-retry-with-backoff.md)

## Steps

1. Create the journal table: one row per step call, per attempt.

```ts sample
import { Migration, OrmDriver, OrmMigration } from '@spinajs/orm';

@Migration('default')
export class CreateExportJobSteps_2026_12_13_09_10_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('export_job_steps', (t) => {
      t.string('JobId', 36).notNull();
      t.int('Attempt').notNull();
      t.int('Seq').notNull();
      t.string('StepKey', 128).notNull();
      t.string('Status', 16).notNull();
      t.longtext('Result');
      t.boolean('ResultStored').notNull();
    });
    await connection.index().name('export_job_steps_job_idx').table('export_job_steps').columns(['JobId']);
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('export_job_steps').ifExists();
  }
}
```

2. Load the journal into `JournalRecord`s and build the replay map. Pass `fromStep` to drop that step and everything after it.
3. Run each step through `step()`: a key in the map returns the stored result and is recorded `skipped`; any other key runs and is recorded `succeeded` or `failed`.

```ts sample
import { DI } from '@spinajs/di';
import { buildReplayMap, type JournalRecord } from '@spinajs/durable';
import { Orm, type OrmDriver } from '@spinajs/orm';

interface StepRow {
  StepKey: string;
  Status: string;
  Result: string | null;
  ResultStored: unknown;
  Attempt: number;
  Seq: number;
}

export class StepJournal {
  protected seq = 0;

  protected constructor(
    protected readonly driver: OrmDriver,
    protected readonly jobId: string,
    protected readonly attempt: number,
    protected readonly replay: Map<string, unknown>,
  ) {}

  public static async open(jobId: string, attempt: number, fromStep?: string): Promise<StepJournal> {
    const driver = (await DI.resolve(Orm)).Connections.get('default')!;
    const rows = (await driver.select().from('export_job_steps').where('JobId', jobId)) as StepRow[];
    const records: JournalRecord[] = rows.map((r) => ({
      key: r.StepKey,
      status: r.Status as JournalRecord['status'],
      result: r.Result === null ? null : JSON.parse(r.Result),
      resultStored: !!r.ResultStored,
      attempt: Number(r.Attempt),
      seq: Number(r.Seq),
    }));
    return new StepJournal(driver, jobId, attempt, buildReplayMap(records, fromStep));
  }

  public async step<T>(key: string, fn: () => Promise<T>, options: { store?: boolean } = {}): Promise<T> {
    const seq = ++this.seq;
    if (this.replay.has(key)) {
      const value = this.replay.get(key) as T;
      await this.record(seq, key, 'skipped', value, true);
      return value;
    }
    try {
      const value = await fn();
      const store = options.store !== false;
      await this.record(seq, key, 'succeeded', value, store);
      return value;
    } catch (err) {
      await this.record(seq, key, 'failed', null, false);
      throw err;
    }
  }

  protected async record(seq: number, key: string, status: JournalRecord['status'], result: unknown, stored: boolean): Promise<void> {
    await this.driver
      .insert()
      .into('export_job_steps')
      .values({
        JobId: this.jobId,
        Attempt: this.attempt,
        Seq: seq,
        StepKey: key,
        Status: status,
        Result: stored ? JSON.stringify(result ?? null) : null,
        ResultStored: stored,
      });
  }
}
```

4. Write the job as a sequence of named steps. On a retry, `select` and `render` return their stored values and only `upload` runs again.

```ts
export async function exportInvoices(jobId: string, attempt: number, month: string, fromStep?: string): Promise<string> {
  const journal = await StepJournal.open(jobId, attempt, fromStep);

  const ids = await journal.step('select', () => selectInvoiceIds(month));
  const csv = await journal.step('render', () => renderCsv(ids));
  const { url } = await journal.step('upload', () => upload(`invoices-${month}.csv`, csv));
  return url;
}
```

## How it works

1. `buildReplayMap(rows, fromKey?)` sorts the records by `attempt`, then `seq`, and keeps the `result` of every `succeeded` or `skipped` record by `key`. A later attempt's value for a key replaces an earlier one.
2. `failed`, `running` and `aborted` records are never replayed, and neither is a completed record with `resultStored: false`: that step runs again. A missing `resultStored` counts as stored.
3. With `fromKey`, the map finds the latest attempt that reached that key and leaves out that record and every key recorded after it in that attempt, in every attempt. Earlier steps keep their results.
4. Recording a replayed step as `skipped`, with its value, carries the value into the new attempt. A later `fromKey` cut then still sees which steps came before it.

See [What it provides](../README.md#what-it-provides) and how the workflow engine keys its calls in [Steps and replay](../../workflow/01-steps-and-replay.md).

## Variations

- **Rerun from a step.** `exportInvoices(jobId, attempt, month, 'upload')` keeps `select` and `render` and runs `upload` again even though it succeeded before.
- **A result you do not want to store.** `journal.step('render', fn, { store: false })` records `ResultStored = false`, so the step runs again on the next attempt instead of keeping a large or secret value in the journal.
- **Steps in a loop.** Give each call its own key, `page#${n}`, so every page is replayed on its own.

## Pitfalls

- **Keys must be the same on every attempt.** A key built from the time, a random value or a changing list order never matches the journal, and the step runs again.
- **Results go through JSON.** A `Date` comes back as a string, a `Map` as `{}`, `undefined` as `null`. Return plain data from a step, or use `store: false`.
- **A step that failed half way runs again from its start.** Make each step idempotent, or split it into smaller steps.
- **A replica that lost its lease can still append journal rows.** These inserts are not fenced. When that matters, write the journal row together with a fenced `UPDATE` of the job row in one transaction and roll back when the update matched no row (see [Run several writes in one transaction](../../orm/recipes/04-run-writes-in-a-transaction.md)).

## See also

- [Retry a failed row later with backoff](03-retry-with-backoff.md)
- [Retry a failed job and resume where it stopped](../../scheduler/recipes/02-retry-and-resume.md)
- [Workflow steps and replay](../../workflow/01-steps-and-replay.md)
