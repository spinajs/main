# audit-http recipes

Task-by-task guides to `@spinajs/audit-http`: recording HTTP requests in the audit trail, keeping secrets out of it, and refusing requests that cannot be recorded.

| Recipe | Use it when |
| --- | --- |
| [Audit the routes that change data](01-audit-the-routes-that-change-data.md) | You need a record of who called which write route, with what body and outcome |
| [Keep secrets out of audit events](02-keep-secrets-out-of-audit-events.md) | Routes take PINs, tokens or large uploads that must not land in the trail as they are |
| [Refuse requests that cannot be audited](03-refuse-requests-that-cannot-be-audited.md) | An admin action must not run unless its record is stored |
