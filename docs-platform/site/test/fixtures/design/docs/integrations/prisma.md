# Use Prisma for data access

Wrap one `PrismaClient` in a SpinaJS service and inject it where you query.

## When to use

- The team already has a Prisma schema and its migrations.

## Steps

1. Install the client.

```sh
npm install @prisma/client @prisma/adapter-pg
```

2. Write a service that owns the client. `resolve()` connects, `dispose()` disconnects.
