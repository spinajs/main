# durable recipes

Task-first guides to `@spinajs/durable`, the kernel under the scheduler, workflows, the outbox and idempotency: fenced row leases, heartbeats, retries with backoff, step replay from a journal, fake time and fault injection, for work tables of your own.

| Recipe | Use it when |
| --- | --- |
| [Process each row on one replica with a fenced lease](01-claim-a-row-on-one-replica.md) | Several replicas poll one work table and each row must run on one of them at a time |
| [Keep a lease alive while long work runs](02-keep-a-lease-alive.md) | A row's work outlives its lease, reports progress or can be cancelled |
| [Retry a failed row later with backoff](03-retry-with-backoff.md) | A failed row must come back after a growing delay, even after a restart |
| [Skip finished steps when a row runs again](04-resume-from-a-journal.md) | A retry must not repeat the expensive steps that already completed |
| [Test lease and retry timing with a fake clock](05-test-with-a-fake-clock.md) | A test must cover leases, renewals, clock skew or downtime without waiting |
| [Simulate a crash at a named fault point](06-inject-faults.md) | A test must prove that the outbox, a workflow or a run recovers from a crash in the worst spot |
