---
"@spinajs/queue": major
"@spinajs/queue-templates-pdf": patch
---

Every field of `IMessageOptions`, the second argument of the static `emit()` of a job or an event, is optional, so `SendInvoice.emit(values, { ScheduleDelay: 60_000 })` compiles without a cast. Migration: in strict mode, code that reads a field of an `IMessageOptions` value as always present no longer compiles; give it a default, as in `const delay: number = options.ScheduleDelay ?? 0`.
