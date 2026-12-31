# Test two processes in one test

`@spinajs/message-bus/testing` has a wire that several buses share. Each bus stands for one process, without an application and without a broker.

## When to use

- A service keeps something in memory and must drop it when another process changes it.
- You want to test a gap or a refused message, which are hard to cause with a real transport.

## Steps

1. Create one `FakeWire`, and a `ProcessBus` with a `FakeTransport` for each process.
2. Give each bus to an instance of your service.
3. Wait for `live()`. The first gap has reached every listener by then.
4. Publish on one side and look at the other.

```ts sample
import { FakeTransport, FakeWire, ProcessBus } from '@spinajs/message-bus/testing';

export async function changeReachesTheOtherProcess(): Promise<string[]> {
  const wire = new FakeWire();
  const web = new ProcessBus(new FakeTransport(wire));
  const worker = new ProcessBus(new FakeTransport(wire));
  const heard: string[] = [];
  worker.subscribe(
    ({ tags }) => heard.push(...tags),
    () => heard.push('gap'),
  );
  await worker.live();

  await web.publish(['rates:eur']);
  wire.gaps.emit();

  await Promise.all([web.dispose(), worker.dispose()]);
  return heard; // ['gap', 'rates:eur', 'gap']
}
```

## Variations

| To test | Do |
| --- | --- |
| A transport that refuses a message | `wire.down = true`; `publish` rejects |
| A transport that cannot listen at first | `new FakeTransport(wire, 2)`: two calls fail, the third succeeds. `ProcessBus` tries again after 5 ms |
| A gap | `wire.gaps.emit()` |
| A message of another process | `wire.receivers.emit({ origin: 'other', tags: ['rates:eur'] })` |
| What was sent | `wire.sent`, a list of `{ origin, tags }` |
| A whole application | Register a subclass of `FakeTransport` under `MessageTransport` in `createTestApp({ register })` |

## See also

- [Publish and listen](../01-publish-and-listen.md)
- [Apps side by side](../../testing/recipes/03-apps-side-by-side.md): two applications in one test.
