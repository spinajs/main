---
'@spinajs/replay': minor
---

`DomainReplayService` takes the recording source, the replayer, the state source and the `replay.*` limits from the container it was built in. In a child container with `isolateSingletons: true`, for example `createTestApp({ scope: 'child' })`, a replay finds the parts registered there.

An application can replace the state source: when several are registered under `StateSource`, the one registered last is used. Two of them used to fail every replay with `InvalidOperation`. If you replace the one of `@spinajs/replay-orm`, import that package before your own source.
