# audit recipes

Task-first guides to the audit trail: recording your own events, the producers that record for you, reading the trail back, masking and erasure, sealed trails with verification, and audit assertions in tests.

| Recipe | Use it when |
| --- | --- |
| [Record who did what in your own code](01-record-your-own-events.md) | A business action must be traceable, refused when it cannot be recorded, or committed with its data change |
| [Record requests, jobs, reads and logins without record() calls](02-record-requests-jobs-and-reads.md) | Routes, queue jobs, sensitive reads, logins, scheduler operations or file access must be audited |
| [Show a record's history, a user's activity and one request](03-read-the-trail.md) | A screen, a review or another system needs the events back |
| [Keep secrets out of the trail and erase a person's data](04-mask-and-erase.md) | Payloads hold secrets or personal data, or a customer asks to be forgotten |
| [Seal a trail and prove nobody changed it](05-seal-and-verify.md) | The trail must be tamper evident and checked on a schedule |
| [Check in tests what your code records](06-test-recorded-events.md) | A test must assert on audit events or on a failed audit write |
