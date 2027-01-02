---
"@spinajs/authn": major
---

`MemoryAuthnThrottle` builds its tables itself. `FlowLimiter`, `MemoryThrottleConfig`, `DEFAULT_MEMORY_THROTTLE` and the section `authn.throttle.memory` are gone. The three numbers of that section were the defaults of `KeyedBackoff`, which apply now (8 rows swept per attempt, 60 s, 1000 ms), so an application that never set them sees no change.

To migrate, delete `authn.throttle.memory` from the configuration; the boot refuses it. An application that registered its own `FlowLimiter` extends `StoreAuthnThrottle` with a `ThrottleStore` of its own.
