---
'@spinajs/authn-testing': major
---

`FakeClock` extends `ManualClock` of `@spinajs/util` and adds only the faked `Date` and `ctx()`. `FakeClock.tick(ms)` is removed: call `advance(ms)`. A negative or `NaN` value no longer throws.
