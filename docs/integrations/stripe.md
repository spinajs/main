# Take payments with Stripe

Keep one Stripe client in a SpinaJS service, start Checkout from a route, and receive Stripe's webhooks on a route that checks the signature over the exact bytes Stripe sent. Each event is handled once, keyed by its id.

## When to use

- You sell through Stripe Checkout or Stripe Billing and react to its events (`checkout.session.completed`, `invoice.paid`, …).
- You want the webhook route to refuse anything Stripe did not sign, and to ignore Stripe's retries of an event you already handled.

## What you need

- Packages: `stripe`, and `@spinajs/idempotency` for the once-per-event rule. Import `@spinajs/idempotency` in the app entry before the boot, so its table is migrated with the others.
- The API key and the endpoint's signing secret (`whsec_…`, from the webhook endpoint in the Stripe Dashboard) in the configuration:

  ```ts
  export default {
    stripe: {
      secretKey: process.env.STRIPE_SECRET_KEY,
      webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
    },
  };
  ```

## Steps

1. A service that owns the client.

   ```ts sample title="src/services/stripe.ts"
   import { Config } from '@spinajs/configuration';
   import { Singleton, SyncService } from '@spinajs/di';
   import Stripe from 'stripe';

   @Singleton()
   export class Payments extends SyncService {
     @Config('stripe.secretKey')
     protected SecretKey: string;

     @Config('stripe.webhookSecret')
     public WebhookSecret: string;

     public Client: Stripe;

     public resolve(): void {
       this.Client = new Stripe(this.SecretKey);
       super.resolve();
     }
   }
   ```

2. The webhook route. `@RawBody()` gives the JSON body as received; `constructEvent` throws when the signature does not match it. The event id is the idempotency key, so a retried delivery replays the stored answer instead of running the handler again.

   ```ts sample title="src/controllers/stripe-webhooks.ts"
   import { Autoinject } from '@spinajs/di';
   import { BadRequestResponse, BaseController, BasePath, Header, Ok, Post, Public, RawBody } from '@spinajs/http';
   import { IdempotencyService } from '@spinajs/idempotency';
   import Stripe from 'stripe';
   import { Payments } from '../services/stripe.js';

   @BasePath('webhooks')
   @Public('Stripe calls it; the signature over the raw body is the guard')
   export class StripeWebhooksController extends BaseController {
     @Autoinject()
     protected Payments: Payments;

     @Autoinject()
     protected Idempotency: IdempotencyService;

     @Post('stripe')
     public async receive(@RawBody() raw: Buffer, @Header('stripe-signature', null, { required: true }) signature: string) {
       let event: Stripe.Event;
       try {
         event = this.Payments.Client.webhooks.constructEvent(raw, signature, this.Payments.WebhookSecret);
       } catch {
         return new BadRequestResponse({ message: 'invalid signature' });
       }

       await this.Idempotency.run({ namespace: 'stripe:webhook' }, event.id, () => this.handle(event), {
         ttl: '3d',
         toReply: () => ({ kind: 'ack', body: null }),
         fromReply: () => undefined,
       });
       return new Ok({ received: true });
     }

     protected async handle(event: Stripe.Event): Promise<void> {
       if (event.type === 'checkout.session.completed') {
         const session = event.data.object;
         this._log.info(`checkout ${session.id} paid by ${session.customer_details?.email ?? 'unknown'}`);
       }
     }
   }
   ```

3. A route that starts Checkout. It is an ordinary route with an ordinary guard: here only a signed-in user may start a payment.

   ```ts sample title="src/controllers/checkout.ts"
   import { IsAuthenticated } from '@spinajs/authz-http';
   import { Autoinject } from '@spinajs/di';
   import { BaseController, BasePath, Body, Ok, Policy, Post } from '@spinajs/http';
   import { Payments } from '../services/stripe.js';

   export class StartCheckout {
     /** @pattern ^price_ */
     public priceId: string;

     constructor(data: Partial<StartCheckout>) {
       Object.assign(this, data);
     }
   }

   @BasePath('checkout')
   @Policy(IsAuthenticated)
   export class CheckoutController extends BaseController {
     @Autoinject()
     protected Payments: Payments;

     @Post('/')
     public async start(@Body() input: StartCheckout) {
       const session = await this.Payments.Client.checkout.sessions.create({
         mode: 'payment',
         line_items: [{ price: input.priceId, quantity: 1 }],
         success_url: 'https://app.example.com/billing/done',
         cancel_url: 'https://app.example.com/billing',
       });
       return new Ok({ url: session.url });
     }
   }
   ```

## How it works

- `JsonBodyParser` keeps the received bytes in `req.rawBody` next to the parsed `req.body`; `@RawBody()` hands that `Buffer` to the action. The signature is computed over those bytes, so a re-serialized `req.body` would not match.
- `CsrfGuard` lets the webhook through: Stripe's request carries no `Origin`, no `Sec-Fetch-Site` and no cookie.
- `IdempotencyService.run` claims the event id. The first delivery runs `handle()` and stores an `ack`; a retry within `ttl` replays it without running `handle()`. A delivery that arrives while the first still runs fails with `IdempotencyInFlight`, Stripe sees an error status and retries later. A handler that throws releases the key, so Stripe's retry runs it again.
- `@Public(reason)` records why the route is open; the signature check is the guard.

## Variations

- **Subscriptions.** Create the session with `mode: 'subscription'` and react to `customer.subscription.updated` and `invoice.paid`.
- **Work in the background.** In `handle()`, emit a queue job with the event id and answer at once; the job does the slow part. See [`@spinajs/queue`](../queue/README.md).
- **One process, no database.** Set `idempotency.store: 'MemoryIdempotencyStore'`.

## Pitfalls

- **The raw body exists only for JSON.** `req.rawBody` is set by the JSON parser. Keep the webhook's content type `application/json` (Stripe sends it) and keep any middleware that rewrites the body away from this route.
- **`@Body({ sensitive })` drops the raw body.** Do not mix a sensitive body argument with `@RawBody()` on one route.
- **Use the endpoint's own secret.** Each webhook endpoint, and the Stripe CLI's `stripe listen`, has its own `whsec_…`; a secret of another endpoint fails every signature.
- **Keep `ttl` at least as long as Stripe retries.** Stripe retries a failed delivery for up to three days in live mode.

## See also

- [Route arguments](../http/04-route-arguments.md): `@RawBody()` and `@Header()`.
- [Server middlewares](../http/15-server-middlewares.md): the body parsers and `CsrfGuard`.
- [`@spinajs/idempotency`](../idempotency/README.md): keys, leases and stores.
- [Policies](../http/13-policies.md): `@Public(reason)`.
- [Paddle and Lemon Squeezy](paddle-and-lemon-squeezy.md): the same webhook pattern.
