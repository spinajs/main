---
"create-spinajs": patch
---

The `full` template names its mail dispatcher by class name: `authn.local.mail.delivery: 'InlineAuthnMailDispatcher'`. An application created before this change that still has `'inline'` needs the same edit in `src/config/authn.ts`.
