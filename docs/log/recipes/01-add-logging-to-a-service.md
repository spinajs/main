# Add logging to a service

Give a service its own named logger and write entries that stay useful after the fact: structured fields, a full error chain, and a name that rules can route. Every logger with no routing configured writes to a colored console.

## When to use

- A new service, controller or job needs to report what it does and what failed.
- You want fields (`orderId`, `userId`) that a JSON collector can search, not only text.
- A failure must keep its stack, `cause` chain and error `code`.

## What you need

- Packages: `@spinajs/log`, `@spinajs/di`, `@spinajs/configuration`
- `experimentalDecorators` in `tsconfig.json` for `@Logger`.
- `@spinajs/log` imported once: the import registers the `Log` factory and every shipped target. See [Install](../README.md#install).

## Steps

1. Resolve `Configuration` before the first log line. Until it is resolved, `DI.resolve(Log, ...)` returns a buffering proxy, not the real logger.
2. Add a `@Logger('<name>')` property to the service. Use a dotted name (`billing.invoices`) so rules can match the whole area with `billing.*`.
3. Log with one of the three call shapes:
   - a string: `log.info('sent %d reminders', count)`, printf style;
   - an object, then a message: `log.info({ invoiceId }, 'invoice ${invoiceId} sent')`. The fields go into the entry, and `${...}` in the message reads them;
   - an `Error`, then a message: `log.error(err, 'cannot send invoice %d', id)`.
4. Pick the level by meaning: `trace` and `debug` for detail, `info` and `success` for normal events, `warn` for something odd, `error` and `fatal` for failures, `security` for audit events.

```ts sample
import { DI, Injectable, Singleton } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Log, Logger } from '@spinajs/log';

interface IInvoice {
  id: number;
  customerEmail: string;
  totalCents: number;
}

@Singleton()
@Injectable()
class InvoiceMailer {
  @Logger('billing.invoices')
  protected Log!: Log;

  public async sendAll(invoices: IInvoice[], send: (invoice: IInvoice) => Promise<void>): Promise<number> {
    this.Log.info('sending %d invoices', invoices.length);
    let sent = 0;

    for (const invoice of invoices) {
      if (invoice.totalCents <= 0) {
        this.Log.warn({ invoiceId: invoice.id, totalCents: invoice.totalCents }, 'skipping invoice ${invoiceId}: total is ${totalCents}');
        continue;
      }

      try {
        await send(invoice);
        sent++;
      } catch (err) {
        this.Log.error(new Error(`mail for invoice ${invoice.id} failed`, { cause: err }), 'invoice %d not sent', invoice.id);
      }
    }

    this.Log.success({ sent, total: invoices.length }, '${sent} of ${total} invoices sent');
    return sent;
  }
}

async function main() {
  await DI.resolve(Configuration);

  const mailer = DI.resolve(InvoiceMailer);
  await mailer.sendAll(
    [
      { id: 1, customerEmail: 'ann@example.com', totalCents: 4900 },
      { id: 2, customerEmail: 'bob@example.com', totalCents: 0 },
      { id: 3, customerEmail: 'eve@example.com', totalCents: 1200 },
    ],
    async (invoice) => {
      if (invoice.id === 3) {
        throw Object.assign(new Error('mailbox full'), { code: 'EMAILBOX' });
      }
    },
  );
}

void main();
```

The console shows one line per entry, in the default layout `${datetime} ${level} ${message} ... (${logger})`. The error line adds `Exception: mail for invoice 3 failed`.

## How it works

- `@Logger('billing.invoices')` defines a getter that resolves the logger on first read. Every resolve of the same name returns the same instance from `Log.Loggers`.
- On first resolve, the logger reads `logger.targets` and `logger.rules` once and keeps the targets whose rules match its name. With no rules configured, that is one `ConsoleTarget` for every level.
- A level method first checks the logger's minimum level and returns at once when the level is below it, so a disabled `debug` call costs almost nothing.
- The entry is a set of variables: the call fields, `logger`, `level`, `message`, `error`, plus ambient [context](04-add-request-context.md). The `error` serializer turns an `Error` into `name`, `message`, `stack` (with every `cause`) and `code`.

See [Logging API](../01-logging-api.md) for every call shape, the printf specifiers and the field templates.

## Variations

- **Child loggers.** `this.Log.child('retry')` returns the logger `billing.invoices.retry`, with a copy of the parent's variables. Rules route it on its own name.
- **Fields on every entry of one logger.** `this.Log.addVariable('provider', 'ses')` adds `provider` to every later entry of that logger. A function value is called each time a text layout renders it.
- **Warn once per process.** `this.Log.warnOnce('legacy-template', 'invoice template v1 is deprecated')` writes only the first time the process sees that key on that logger name, and returns whether it wrote.
- **Time a step.** `this.Log.timeStart('batch')` and later `this.Log.timeEnd('batch')` return the elapsed milliseconds. For metrics and slow-call alerts, use [Perf](08-find-slow-code.md) instead.
- **Without decorators.** `DI.resolve(Log, ['billing.invoices'])` gives the same logger in a plain function.
- **Rich objects as fields.** Register a serializer for a field name, eg. `registerSerializer('req', ...)`, so a whole object turns into a small record. See [Structured logging and serializers](../11-structured-logging-and-serializers.md#custom-serializers).

## Pitfalls

- **Untrusted input in a printf argument.** Text targets render the finished message through the layout again, so `log.warn('login failed for %s', email)` with `email = '${env:DB_PASSWORD}'` prints the variable. Put input into fields: `log.warn({ email }, 'login failed for ${email}')`. Field templates escape `$`.
- **An `Error` as a printf argument.** `log.error('save failed: %s', err)` turns the error into text and loses its stack in JSON targets. Pass it first: `log.error(err, 'save failed')`.
- **Variables on a second resolve.** `DI.resolve(Log, ['billing', { region: 'eu' }])` returns the existing `billing` logger and ignores the variables. Call `addVariable()` on it.
- **A logger taken before `Configuration` resolves** stays a proxy: its entries are replayed later, but `setLevel()`, `addTarget()` and `flush()` on it do nothing. Resolve loggers after configuration, or use `@Logger`, which resolves lazily.
- **Reserved field names.** Fields named `logger`, `level` or `message` are ignored; the entry keeps its own values.

## See also

- [Logging API](../01-logging-api.md)
- [Structured logging and serializers](../11-structured-logging-and-serializers.md)
- [Send logs to different places per environment](02-route-logs-per-environment.md)
- [Add a request id and trace id to every log line](04-add-request-context.md)
