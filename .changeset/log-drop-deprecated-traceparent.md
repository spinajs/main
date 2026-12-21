---
"@spinajs/log": major
---

The deprecated `traceparent` helpers `parseTraceparent`, `newTraceContext`, `formatTraceparent`, `randomTraceId`, `randomSpanId` and the `ITraceContext` type are removed: use `extractTraceContext`, `activeTraceIds` / `childTraceIds`, `traceparentOf` / `injectTraceContext` and `TraceIds` of `@spinajs/tracing`.
