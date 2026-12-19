---
"@spinajs/scheduler": minor
"@spinajs/scheduler-http": patch
---

From the 3.x merge-up (#932): `getRun` and `GET /scheduler/runs/:id` return each step's stored return value as `steps[].result`, with `steps[].resultStored` telling a dropped value from a step that returned nothing.
