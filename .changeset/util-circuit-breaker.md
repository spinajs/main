---
"@spinajs/util": minor
---

The circuit breaker can open after a number of failures in a row: `addCircuitBreaker({ ConsecutiveFailures: 5 })`. Before, it knew a failure ratio in a time window only. The new class `CircuitBreaker` is the breaker without a pipeline: `breaker.execute(call)` guards calls of any result type with one state. A trial call that never settles no longer blocks the circuit: once it has run for `BreakDuration`, the next call is a trial too. In existing pipelines this also lets a second trial start beside one slower than `BreakDuration`.
