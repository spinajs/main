# Receive Paddle and Lemon Squeezy webhooks

Both providers sign each webhook over the raw request body. The route is the same for both: read the raw body and the signature header, check the signature, then handle the event once. Only the check differs: Paddle's SDK does it, Lemon Squeezy's is an HMAC you compute.

## When to use

- You sell through Paddle Billing or Lemon Squeezy and react to their events.
- You want the webhook route to refuse unsigned or altered requests, and to ignore repeated deliveries.

## What you need

- Packages: `@paddle/paddle-node-sdk` for Paddle (Lemon Squeezy needs only `node:crypto`), and `@spinajs/idempotency`, imported in the app entry before the boot.
- The signing secrets in the configuration: the secret key of the Paddle notification destination, and the signing secret of the Lemon Squeezy webhook.

  ```ts
  export default {
    paddle: { apiKey: process.env.PADDLE_API_KEY, webhookSecret: process.env.PADDLE_WEBHOOK_SECRET },
    lemonSqueezy: { webhookSecret: process.env.LEMON_SQUEEZY_WEBHOOK_SECRET },
  };
  ```

## Steps

1. The Paddle route. `unmarshal` checks the `Paddle-Signature` header against the body and returns the typed event; it throws when they do not match. `eventId` is the idempotency key.

   ```ts sample title="src/controllers/paddle-webhooks.ts"
   import { Config } from '@spinajs/configuration';
   import { Autoinject } from '@spinajs/di';
   import { BadRequestResponse, BaseController, BasePath, Header, Ok, Post, Public, RawBody } from '@spinajs/http';
   import { IdempotencyService } from '@spinajs/idempotency';
   import { EventName, Paddle } from '@paddle/paddle-node-sdk';
   import type { EventEntity } from '@paddle/paddle-node-sdk';

   @BasePath('webhooks')
   @Public('Paddle calls it; the signature over the raw body is the guard')
   export class PaddleWebhooksController extends BaseController {
     @Config('paddle.apiKey')
     protected ApiKey: string;

     @Config('paddle.webhookSecret')
     protected Secret: string;

     @Autoinject()
     protected Idempotency: IdempotencyService;

     @Post('paddle')
     public async receive(@RawBody() raw: Buffer, @Header('paddle-signature', null, { required: true }) signature: string) {
       let event: EventEntity;
       try {
         event = await new Paddle(this.ApiKey).webhooks.unmarshal(raw.toString('utf8'), this.Secret, signature);
       } catch {
         return new BadRequestResponse({ message: 'invalid signature' });
       }

       await this.Idempotency.run({ namespace: 'paddle:webhook' }, event.eventId, () => this.handle(event), {
         ttl: '3d',
         toReply: () => ({ kind: 'ack', body: null }),
         fromReply: () => undefined,
       });
       return new Ok({ received: true });
     }

     protected async handle(event: EventEntity): Promise<void> {
       if (event.eventType === EventName.TransactionCompleted) {
         this._log.info(`transaction ${event.data.id} completed`);
       }
     }
   }
   ```

2. The Lemon Squeezy route. The `X-Signature` header is the hex HMAC-SHA256 of the raw body with the signing secret; compare it in constant time. Lemon Squeezy sends no event id, so the key is the event name, the object id and its `updated_at`.

   ```ts sample title="src/controllers/lemon-squeezy-webhooks.ts"
   import { createHmac, timingSafeEqual } from 'node:crypto';
   import { Config } from '@spinajs/configuration';
   import { Autoinject } from '@spinajs/di';
   import { BadRequestResponse, BaseController, BasePath, Header, Ok, Post, Public, RawBody } from '@spinajs/http';
   import { IdempotencyService } from '@spinajs/idempotency';

   interface LemonSqueezyEvent {
     meta: { event_name: string; custom_data?: Record<string, unknown> };
     data: { id: string; type: string; attributes: { updated_at: string } & Record<string, unknown> };
   }

   function signed(raw: Buffer, signature: string, secret: string): boolean {
     const expected = Buffer.from(createHmac('sha256', secret).update(raw).digest('hex'), 'utf8');
     const received = Buffer.from(signature, 'utf8');
     return expected.length === received.length && timingSafeEqual(expected, received);
   }

   @BasePath('webhooks')
   @Public('Lemon Squeezy calls it; the signature over the raw body is the guard')
   export class LemonSqueezyWebhooksController extends BaseController {
     @Config('lemonSqueezy.webhookSecret')
     protected Secret: string;

     @Autoinject()
     protected Idempotency: IdempotencyService;

     @Post('lemon-squeezy')
     public async receive(@RawBody() raw: Buffer, @Header('x-signature', null, { required: true }) signature: string) {
       if (!raw || !signed(raw, signature, this.Secret)) {
         return new BadRequestResponse({ message: 'invalid signature' });
       }

       const event = JSON.parse(raw.toString('utf8')) as LemonSqueezyEvent;
       const key = `${event.meta.event_name}:${event.data.id}:${event.data.attributes.updated_at}`;
       await this.Idempotency.run({ namespace: 'lemon-squeezy:webhook' }, key, () => this.handle(event), {
         ttl: '1d',
         toReply: () => ({ kind: 'ack', body: null }),
         fromReply: () => undefined,
       });
       return new Ok({ received: true });
     }

     protected async handle(event: LemonSqueezyEvent): Promise<void> {
       if (event.meta.event_name === 'order_created') {
         this._log.info(`order ${event.data.id} created`);
       }
     }
   }
   ```

## How it works

- `JsonBodyParser` keeps the received bytes in `req.rawBody`; `@RawBody()` passes them to the action. Both signatures are computed over those bytes, never over a re-serialized `req.body`.
- `timingSafeEqual` throws on buffers of different lengths, so the length is compared first; a wrong length is a wrong signature.
- `IdempotencyService.run` runs `handle()` for the first delivery of a key and replays the stored `ack` for a repeat within `ttl`. A handler that throws releases the key, so the provider's retry runs it again.
- `CsrfGuard` lets both routes through: a provider's request carries no `Origin`, no `Sec-Fetch-Site` and no cookie.

## Variations

- **Paddle's check without the event.** `paddle.webhooks.isSignatureValid(body, secret, signature)` answers a boolean.
- **Signature first, parse later.** For Lemon Squeezy the signature check needs only the raw body, so a route can refuse a forged request before parsing anything.
- **Work in the background.** Emit a queue job from `handle()` and answer at once. See [`@spinajs/queue`](../queue/README.md).

## Pitfalls

- **The raw body exists only for JSON.** Both providers send `application/json`; keep middleware that rewrites the body away from these routes, and do not use `@Body({ sensitive })` on them, which drops the raw body.
- **Lemon Squeezy retries briefly.** Any status other than 200 is a failure; it retries twice, after about 5 and 25 seconds, then gives up. Answer 200 once the event is stored, and do slow work later.
- **Never compare signatures with `===`.** A plain string comparison leaks timing; use `timingSafeEqual`.

## See also

- [Stripe](stripe.md): the same pattern with Stripe's SDK, and Checkout.
- [Route arguments](../http/04-route-arguments.md): `@RawBody()` and `@Header()`.
- [`@spinajs/idempotency`](../idempotency/README.md).
- [Integrations](README.md).
