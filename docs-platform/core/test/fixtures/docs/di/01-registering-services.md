# Registering services

Register a class under a key so the container can build it later.

## How it works

`DI.register(SmtpMailer).as(MailService)` adds a registration for the key. Nothing is built until the first resolve.

```ts
DI.register(SmtpMailer).as(MailService);
```

### Keys are names

A key is a class or a string name.

## Replacing a registered service

Register the service again under the same key; the last registration wins. See [Lifetimes](04-lifetimes.md#singleton).

## Example

Register a mail transport.

## Example

Register a second transport for tests.
