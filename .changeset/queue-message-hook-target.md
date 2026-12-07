---
'@spinajs/queue': minor
---

`QueueMessageHook` registrations can carry a condition on the message: `@Injectable(QueueMessageHook, { when: (t: IQueueMessageTarget) => ... })`, where `IQueueMessageTarget` is `{ name, type, phase: 'emit' | 'handle' }`. Every emit and every handle resolves `Array.ofType(QueueMessageHook).for(target)`, so a hook whose condition rejects the message is neither built nor run. Hooks registered without `when` run for every message, as before. A hook registered with `@NewInstance()` or through a factory, which the plain list left out, now runs and is built for every emit and every handle.
