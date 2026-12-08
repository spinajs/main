---
"@spinajs/log": patch
---

The uncaught-exception and unhandled-rejection handlers accept a reason that is not an `Error` (`throw null`, `Promise.reject()`, a plain object): it is logged as an `Error` whose message shows the reason, with the reason as its `cause`. An `Error` of another realm is logged as it is, with its own stack. Before the configuration was resolved, reading its `message` threw inside the handler: the reason was lost, and a thrown `null` ended the process with 7 without a flush.
