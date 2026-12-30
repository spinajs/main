# Examples

**The framework at a glance. Then one sample per part.**

Start with how SpinaJS fits together, then open the part you need. The files on each example page are complete.

## How SpinaJS fits together

```mermaid
flowchart TB
  subgraph build["Build time"]
    code["Your code"] --> compiler["spinajs build (@spinajs/compiler, does not run your code)"]
    compiler --> manifest["app.manifest.json"]
    manifest --> artifacts["openapi.json, asyncapi.json, typed client, config types"]
  end
  subgraph boot["Boot"]
    sources["Configuration: files, env, secret stores, database"] --> container["DI container"]
    container --> bootstrappers["Bootstrappers"]
  end
  subgraph run["Run time"]
    direction TB
    entries["Entry points: HTTP server, sockets, queue workers, scheduler, CLI"]
    cross["Cross-cutting: authn, authz, validation, audit, tenancy, intl"]
    data["Data: ORM, fs, cache, email, templates"]
    observe["Observability: log, metrics, tracing"]
    entries --> cross --> data
    entries --> observe
  end
  manifest --> container
  bootstrappers --> run
```

The build reads your code without running it and writes the manifest; the app reads the manifest at boot instead of scanning folders. See [What is new in 4.0](../whats-new-4.0.md#manifest-and-compiler).

### A request, end to end

1. **Server middlewares** run on every request, ordered by their `Order`: cookie parser, client address, body parsers, CSRF guard, authentication.
2. **The route** is matched; its policies and `@Access` rules run. A refusal answers 401 or 403 and the action does not run.
3. **Arguments** are read from the path, query, headers and body, converted to the parameter types and validated against the schemas derived from them.
4. **Your action** runs, with the services the container injected into the controller.
5. **The answer** is the response object the action returns (`Ok`, `Created`, `NotFound`, …), or, for a thrown error, an `application/problem+json` body.

## Examples by part

| Example | What it shows | Part | Packages |
| --- | --- | --- | --- |
| [A REST API with validation and the ORM](00-rest-api-with-the-orm.md) | One resource from the request to the table: a route, a checked body, a model and a list filtered by status | End to end | `http`, `validation`, `orm`, `orm-sqlite`, `orm-http` |
| [Dependency injection](01-dependency-injection.md) | A service asks for an abstract class and gets the implementation you registered | Core | `di` |
| [Configuration](02-configuration.md) | A service reads values from config files, with a default and a value per environment | Core | `configuration`, `di` |
| [REST controller](03-rest-controller.md) | Routes, arguments converted to their types, and response objects | HTTP | `http`, `di`, `configuration`, `fs` |
| [Validation from types](04-validation-from-types.md) | A request body checked against its TypeScript type, with limits from JSDoc tags | HTTP | `http`, `cli`, `compiler` |
| [Model and query](05-model-and-query.md) | A model, the migration that creates its table, and a typed query | Data | `orm`, `orm-sqlite`, `orm-cli` |
| [Protect a route](06-protect-a-route.md) | A route that runs only for a caller who holds a permission on the invoice in its path | Security | `authn-http`, `authz-http`, `http` |
| [Queue job](07-queue-job.md) | A job sent from a route, run by a worker, with its progress and result stored | Background work | `queue`, `http`, `orm`, `configuration` |
| [Scheduled task](08-scheduled-task.md) | A nightly task that runs on one replica and never overlaps itself | Background work | `scheduler`, `orm` |
| [Audit trail](09-audit-trail.md) | Who paid an invoice, recorded in a trail of its own and read back by person | Security | `audit`, `audit-orm` |
| [Socket contract](10-socket-contract.md) | One type that the socket server is checked against and the client is typed by | Real time | `http-socket-common`, `http-socket`, `http-socket-client` |
| [CLI command](11-cli-command.md) | A command of your app with an argument and a flag, run through `spinajs` | Tooling | `cli` |
| [Testing an app](12-testing-an-app.md) | A test that boots the app, reads a config value and calls a route over HTTP | Tooling | `testing`, `http` |

## The code at a glance

Short extracts from the examples above. Imports and surrounding code are left out.

### [Dependency injection](01-dependency-injection.md)

```ts
@Injectable()
export class SignupService {
  @Autoinject()
  protected Hasher: PasswordHasher;

  public signup(email: string, password: string) {
    return {
      email,
      passwordHash: this.Hasher.hash(password),
    };
  }
}
```

### [Configuration](02-configuration.md)

```ts
@Injectable()
export class Mailer {
  @Config('mailer.fromAddress', {
    defaultValue: 'no-reply@localhost',
  })
  protected FromAddress: string;
  // …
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
  /**
   * @minLength 1
   * @maxLength 80
   */
  public name: string;
  /** @format email */
  public email: string;
}
```

### [Model and query](05-model-and-query.md)

```ts
@Model('invoices')
export class Invoice extends ModelBase<Invoice> {
  // …
}

export async function unpaidInvoices(): Promise<Invoice[]> {
  return await Invoice
    .where('Status', 'unpaid')
    .take(50);
}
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

  public async execute(
    progress: JobProgressCallback,
  ) {
    await progress(50, {
      phase: 'render',
      message: `invoice ${this.InvoiceId}`,
    });
    return {
      file: `invoices/${this.InvoiceId}.pdf`,
    };
  }
}
```

### [Scheduled task](08-scheduled-task.md)

```ts
@Schedule('rebuild-index', {
  cron: '0 3 * * *',
  timezone: 'Europe/Warsaw',
  overlap: 'skip',
})
export class RebuildIndex extends ScheduledTask {
  public async execute(ctx: RunContext) {
    const ids = await ctx.step(
      'load documents',
      () => loadDocumentIds(),
    );
    // …
    return { documents: ids.length };
  }
}
```

### [Audit trail](09-audit-trail.md)

```ts
await audit().record(
  {
    kind: 'action',
    action: 'invoice.paid',
    subject: { type: 'invoice', id: invoiceId },
    data: { method },
  },
  { trail: 'billing' },
);

export async function paymentsBy(actor: string) {
  return audit().trail('billing').byActor(actor, {
    actions: ['invoice.paid'],
    order: 'desc',
    limit: 50,
  });
}
```

### [Socket contract](10-socket-contract.md)

```ts
export type Docs = {
  commands: {
    'docs.open': [
      { id: string },
      {
        id: string;
        title: string;
        revision: number;
      },
    ];
  };
  // …
};

export const DOCS = defineContract<Docs>('docs');
```

### [CLI command](11-cli-command.md)

```ts
@Command(
  'sessions:purge',
  'Purge sessions older than a number of days',
)
@Argument('days', true, 'age in days')
@Option(
  '-d, --dry-run',
  false,
  'count the sessions without deleting them',
)
export class PurgeSessions extends CliCommand {
  public async execute(
    days: string,
    options: { dryRun?: boolean },
  ): Promise<void> {
    // …
  }
}
```

### [Testing an app](12-testing-an-app.md)

```ts
const app = useTestApp({
  // …
});

it('reads its configuration', () => {
  assert.equal(
    app().config.get('app.name'),
    'billing',
  );
});
```

## Recipes

Most examples show one part. A [recipe](../recipes/README.md) builds a whole feature from several packages: sign-in with protected routes, a multi-tenant app, background jobs, uploads to S3, live updates and more.
