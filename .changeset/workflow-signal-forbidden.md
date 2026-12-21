---
"@spinajs/workflow": minor
"@spinajs/workflow-http": minor
---

`WorkflowService.signal()` asks the `SignalAuthorizer` at once when a permissioned wait of that name is already pending. A signer it refuses gets `{ accepted: false, reason: 'forbidden' }` and the signal is not stored; `POST /workflow/instances/:id/signals/:name` answers 403. Before, both answered as if the signal was accepted and the wait rejected it later. The wait still checks the signer when it consumes a signal. `accepted: false` now carries `reason`: `ended`, `duplicate` or `forbidden` (new type `SignalResult`).
