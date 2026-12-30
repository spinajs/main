---
"@spinajs/client": major
"@spinajs/manifest": minor
---

Generated socket contracts and hooks use the names the server registers, prefix included: `chat.send` for the command `send` of `@SocketController('chat')`. The `@OnEvent` handlers of the controller are under `clientEvents`, so `emit()` takes them. `events` holds what the server sends, under the names the contract gives, read from the contract in `@SocketController('chat', { contract })`; without a contract it is empty and no event hook is generated. Hook names stay as they were. `socketFullName(prefix, name)` of `@spinajs/manifest` is exported.

**Breaking only for users of the 4.0 pre-releases:** generate the client again and write the full names in `command()`, `stream()` and `emit()`. In `on()` write the name the contract gives the event; it must be the one the server passes to `emit()`. To keep a generated event hook, bind the controller to a contract that declares the event. The contract may hold the events alone: `defineContract<{ commands: {}; events: { 'chat.message': ChatMessage } }>()`. Do not bind a controller to a contract that also lists the commands or client events of another controller: with `system.manifest.mode` set to `require` the boot fails with `handler-missing`. Split such a contract.
