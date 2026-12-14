# Seal a trail and prove nobody changed it

An auditor asks whether the billing trail is complete and unedited. Mark the trail `sealed`: a scheduled task hashes its events in order into a chain of seals, and `verify()` or `spinajs audit:verify` recomputes the chain and names the first event or seal that does not match. With a seal key, someone who can write the database but cannot read the application's secrets cannot forge new seals.

## When to use

- A regulator, an auditor or a customer contract asks for tamper-evident records.
- You want a scheduled check that fails loudly when a row of the trail was edited, deleted or reordered.
- Retention must delete old events without breaking the proof for the newer ones.

## What you need

- Packages: `@spinajs/audit`, `@spinajs/audit-orm`, `@spinajs/scheduler`, and `@spinajs/cli` for the command
- The trail table and the `audit_seal` table migrated on each connection that holds the trail table
- A seal key secret of at least 32 characters, from the environment

## Steps

1. Mark the trail sealed and give the sealer a key. The first key signs new seals; every listed key verifies the seals it signed.

```ts sample
// config/audit.ts
export default {
  audit: {
    trails: {
      billing: { onFailure: 'reject', integrity: 'sealed', retentionDays: 3650 },
    },
    seal: {
      settleSeconds: 30,
      keys: [{ id: '2026-12', secret: process.env.AUDIT_SEAL_SECRET }],
    },
  },
};
```

2. Migrate the trail table and the seal table.

```ts sample
import { AuditSealTableMigration, AuditTrailTableMigration } from '@spinajs/audit-orm';
import { Migration } from '@spinajs/orm';

@Migration('default')
export class AuditBilling_2026_12_13_00_00_00 extends AuditTrailTableMigration {
  protected override table(): string {
    return 'audit_billing';
  }
}

@Migration('default')
export class AuditSeal_2026_12_13_00_00_01 extends AuditSealTableMigration {}
```

3. Import the scheduler tasks in the app's entry. `AuditSealTask` seals every sealed trail every 60 seconds on the leader; `AuditRetentionTask` prunes daily.

```ts sample
import '@spinajs/audit-orm';
import '@spinajs/audit-orm/scheduler';
```

4. Verify. `verify(source?, pinned?)` returns a report; read it in three levels: tampered, cannot verify, suspect.

```ts sample
import { audit } from '@spinajs/audit';
import type { AuditPinnedHead, AuditVerifyReport } from '@spinajs/audit';

export type Verdict = 'intact' | 'tampered' | 'cannot-verify' | 'suspect';

export async function checkBilling(pinned?: AuditPinnedHead): Promise<{ verdict: Verdict; report: AuditVerifyReport }> {
  const report = await audit().trail('billing').verify(undefined, pinned);
  if (report.tampered) return { verdict: 'tampered', report };
  if (report.unverifiable) return { verdict: 'cannot-verify', report };

  const doubts = report.uncovered.length + report.unexplainedRedactions.length + report.earlyPrunes.length + report.staleUnsealed;
  return { verdict: doubts > 0 || report.keylessHead ? 'suspect' : 'intact', report };
}
```

5. Or run the check from the command line, in a pipeline or a cron job:

```sh
npx spinajs audit:verify billing
npx spinajs audit:verify billing --head 18000:<64 hex digits from the sealer's log>
```

| Result | Exit code |
| --- | --- |
| intact | 0 |
| TAMPERED | 1 |
| SUSPECT | 2 |
| could not run (unknown trail, unreachable connection, trail not sealed, bad `--head`) | 3 |
| CANNOT VERIFY: a seal's key is not configured here | 4 |

## How it works

```mermaid
sequenceDiagram
  participant App as audit().record()
  participant Table as audit_billing
  participant Sealer as AuditSealTask
  participant Seals as audit_seal
  participant Check as verify()
  App->>Table: insert event with data_hash
  Sealer->>Table: read events up to the head noted settleSeconds ago
  Sealer->>Seals: insert seal over the range, chained to the previous seal
  Check->>Table: recompute event digests in seq order
  Check->>Seals: recompute every seal hash and link
  Check-->>Check: report the first mismatch
```

- Every event is written with `data_hash`, the SHA-256 of its canonical payload. A seal hashes the digests of the events of its range (`seq` order, every field but the payload, plus `data_hash`) and the previous seal's hash. With a key, the seal hash is an HMAC.
- The sealer seals only up to the head it noted at least `settleSeconds` earlier, so a transaction that commits a lower `seq` late is not left out. An event is sealed within about two minutes.
- After each seal the sealer logs the new head (`toSeq`, `hash`) at info level on the logger `audit-seal`. That line, kept outside the database, is the pinned head of `verify()` and `--head`.
- Retention on a sealed trail deletes whole sealed ranges and marks their seals pruned; the seals stay, so the chain after them still verifies. An erasure blanks payloads but keeps `data_hash`, so the seals still match.

Details: [Integrity and verification](../07-integrity-and-verification.md).

## Variations

- **Ship the head out.** Route the logger `audit-seal` to an append-only log outside the database, as in [Send logs to different places per environment](../../log/recipes/02-route-logs-per-environment.md), and pass the latest head to `verify()` or `--head`. It catches a rewritten chain, a cut end and a re-signed history up to that head.
- **Rotate the key.** Put the new key first and keep the old one listed: `keys: [{ id: '2027-06', secret: ... }, { id: '2026-12', secret: ... }]`.
- **Add keys to a trail sealed without them.** Set `audit.seal.keylessUpTo: { audit_billing: <to_seq of its last seal> }` in the same change, or the sealer refuses to sign on top of the keyless seals.
- **Seal in a test.** `sealAudit({ trail: 'billing', settleMs: 0 })` of `@spinajs/audit-orm` seals up to the current head at once.
- **One connection.** `verify('reporting')` or `--source reporting` checks the chain on one connection; each connection that holds the table has its own chain.

## Pitfalls

- **SUSPECT is not intact.** Rows no seal covers, payloads blanked without an `erasure` record, prunes the retention does not explain, old unsealed rows and a keyless head all need a look.
- **A key alone does not stop a live rewrite.** Someone who deletes the newest seals and edits the events behind them gets the next sealer run to sign that history again. Only a pinned head from outside the database shows it.
- **Long transactions.** A transaction open longer than `settleSeconds` commits rows into a range already sealed; every later verification lists them as `uncovered`. Raise `settleSeconds` above your longest audited transaction.
- **Do not switch `integrity` back and forth.** Back on `none`, plain retention deletes rows inside sealed ranges, and the next verification reports `count`.
- **A trail with `LogAuditStore` cannot be sealed:** it keeps no table.
- **Run one sealer.** `AuditSealTask` runs on the leader; a second process calling `sealAudit()` on the same table at the same time is refused and reported.

## See also

- [Integrity and verification](../07-integrity-and-verification.md)
- [Erasure](../08-erasure.md)
- [Run a recurring job](../../scheduler/recipes/01-run-a-recurring-job.md)
- [Keep secrets out of the trail and erase a person's data](04-mask-and-erase.md)
