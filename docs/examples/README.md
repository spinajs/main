# Examples

**The framework at a glance. Then one sample per part.**

Start with how SpinaJS fits together, then open the part you need. The files on each example page are complete.

## How SpinaJS fits together

Your code is read once at build time, wired at boot, and served at run time. One container holds it all. [Read the core concepts](../core-concepts.md)

### Build time

1. **Your code**: controllers · models · jobs · commands · config
2. **`spinajs build`**: `@spinajs/compiler`, never runs your code
3. **`app.manifest.json`**: services · routes · models · schedules · contracts
   - openapi.json · asyncapi.json · typed client · config types

### Boot

1. ***DI container***: `@spinajs/di`, one registry, lifetimes, child scopes
2. **Bootstrappers**: the startup hooks of the packages
3. **Configuration**: files · env · secret stores · database

### Run time

- **Entry points**: HTTP server · Sockets · Queue workers · Scheduler · CLI
- **Cross-cutting**: Authn · Authz · Validation · Audit · Tenancy · Intl
- **Data**: ORM · fs · Cache · Email · Templates
- **Observability**: Log · Metrics · Tracing

### A request, end to end

1. Request
2. Server middlewares
3. Route + policies
4. Arguments: convert, validate
5. ***Your action***
6. Services from DI
7. Response or problem+json

## Examples by part

| Example | What it shows | Part | Packages |
| --- | --- | --- | --- |
| [Dependency injection](01-dependency-injection.md) | Register an implementation, inject it anywhere. | Core | `@spinajs/di` |
| [Configuration](02-configuration.md) | Typed values with defaults, from files and env. | Core | `@spinajs/configuration` |
| [REST controller](03-rest-controller.md) | Routes, arguments and typed responses. | HTTP | `@spinajs/http` |
| [Validation from types](04-validation-from-types.md) | The DTO is the schema. JSDoc adds limits. | HTTP | `@spinajs/validation` |
| [Model and query](05-model-and-query.md) | A model, its table and a typed query. | Data | `@spinajs/orm` |
| [Protect a route](06-protect-a-route.md) | Sign-in and permission checks per route. | Security | `@spinajs/authz-http` |
| [Queue job](07-queue-job.md) | Emit from the web process, run in a worker. | Jobs | `@spinajs/queue` |
| [Scheduled task](08-scheduled-task.md) | Named schedules with overlap rules. | Jobs | `@spinajs/scheduler` |
| [Audit trail](09-audit-trail.md) | Record an action, read it back by actor. | Data | `@spinajs/audit` |
| [Socket contract](10-socket-contract.md) | Typed messages the server enforces. | HTTP | `@spinajs/http-socket` |
| [CLI command](11-cli-command.md) | A command with arguments, options and DI. | Core | `@spinajs/cli` |
| [Testing an app](12-testing-an-app.md) | Boot the real container in a test. | Testing | `@spinajs/testing` |
| [REST API with the ORM](00-rest-api-with-the-orm.md) | One resource, from the request to the table. | HTTP | `@spinajs/orm` |

## The code at a glance

### [Dependency injection](01-dependency-injection.md)

```ts
@Injectable(PasswordHasher)
class ScryptHasher extends PasswordHasher { /*…*/ }

class SignupService {
  @Autoinject()
  protected Hasher: PasswordHasher;
}
```

### [Configuration](02-configuration.md)

```ts
export class Mailer {
  @Config('mailer.fromAddress', {
    defaultValue: 'no-reply@localhost',
  })
  protected FromAddress: string;
}
```

### [REST controller](03-rest-controller.md)

```ts
@Get(':id')
public get(@Param() id: number) {
  const user = USERS.find((u) => u.id === id);
  return user
    ? new Ok(user)
    : new NotFound({ message: `no user ${id}` });
}
```

### [Validation from types](04-validation-from-types.md)

```ts
export class CreateUser {
  /** @maxLength 80 */
  public name: string;
  /** @format email */
  public email: string;
}
```

### [Model and query](05-model-and-query.md)

```ts
@Model('invoices')
export class Invoice extends ModelBase<Invoice> {
  @Primary() public Id: number;
  public Status: string;
}

await Invoice.where('Status', 'unpaid').take(50);
```

### [Protect a route](06-protect-a-route.md)

```ts
@Get(':id')
@Access('invoice:read', {
  resource: fromParam('id', 'invoice'),
})
public get(@Param() id: string) {
  return new Ok({ id, status: 'unpaid' });
}
```

### [Queue job](07-queue-job.md)

```ts
@Job()
export class GenerateInvoicePdf extends QueueJob {
  public InvoiceId: number;
  // …
}

await GenerateInvoicePdf.emit({ InvoiceId: id });
```

### [Scheduled task](08-scheduled-task.md)

```ts
@Schedule('rebuild-index', {
  cron: '0 3 * * *',
  overlap: 'skip',
})
export class RebuildIndex extends ScheduledTask {
  // …
}
```

### [Audit trail](09-audit-trail.md)

```ts
await audit().record({
  kind: 'action', action: 'invoice.paid',
  subject: { type: 'invoice', id: invoiceId },
}, { trail: 'billing' });

await audit().trail('billing').byActor(actor);
```

### [Socket contract](10-socket-contract.md)

```ts
export const DOCS = defineContract<Docs>('docs');

@SocketController('docs', { contract: DOCS })
class DocsSocket extends BaseSocketController {
  // …
}
```

### [CLI command](11-cli-command.md)

```ts
@Command('sessions:purge', 'Purge old sessions')
@Argument('days', true, 'age in days')
@Option('-d, --dry-run', false, 'only count them')
export class PurgeSessions extends CliCommand {
  // …
}
```

### [Testing an app](12-testing-an-app.md)

```ts
const app = useTestApp({ /* … */ });

it('reads its configuration', () => {
  assert.equal(
    app().config.get('app.name'),
    'billing',
  );
});
```

### [REST API with the ORM](00-rest-api-with-the-orm.md)

```ts
@BasePath('invoices')
class InvoicesController extends BaseController {
  @Get(':id')
  public async get(@Param() id: number) {
    return new Ok(await Invoice.getOrFail(id));
  }
}
```

## Recipes

Most examples show one part. A [recipe](../recipes/README.md) builds a whole feature from several packages: sign-in with protected routes, a multi-tenant app, background jobs, uploads to S3, live updates and more.
