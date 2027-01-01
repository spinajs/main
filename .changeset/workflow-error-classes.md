---
"@spinajs/workflow": minor
"@spinajs/workflow-http": minor
---

What `WorkflowService` throws extends the class of `@spinajs/exceptions` that fits: `WorkflowNotFound` is a `ResourceNotFound`, `WorkflowNotRegistered` an `InvalidArgument`, and `WorkflowIdConflict`, `WorkflowStartConflict` and `WorkflowNotRetryable` are `ResourceDuplicated`. A controller of your own that lets one through answers 404, 400 or 409; before, it answered 500 unless `@spinajs/workflow-http` was loaded. The answer then carries the message of the error in production too, where the 500 had a general text, and the log line has the level of a client error instead of `error`.

`@spinajs/workflow-http` answers with the same statuses and bodies as before. Its response classes `WorkflowInstanceMissing`, `WorkflowUnknown` and `WorkflowConflict` are gone, because nothing needs them.

What to do: `WorkflowNotRetryable` is no longer an `InvalidOperation`; catch it by its own name.
