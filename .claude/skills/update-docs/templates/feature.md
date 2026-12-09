# <Feature>

<What it does and when to use it, in one to three short sentences.>

## How it works

1. <Entry point: `Class.method()` is called by ...>
2. <Next step, naming the class or method that runs it.>
3. <Result, and the errors that can stop the flow.>

```mermaid
sequenceDiagram
  <only when several actors take part>
```

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |

```ts
<config file snippet with the keys above>
```

## Schema

### `<table>`

| Column | Type | Meaning |
| --- | --- | --- |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |

### <Service>: custom implementation

<When you would replace it, which methods to override, when to register.>

```ts sample title="src/<file>.ts"
<complete custom implementation, its DI registration, and its use>
```

## Important behaviour

- <Ordering, atomicity, caching, concurrency, security guarantee, failure mode or surprising default.>

## Best practices

- <Tip tied to this feature's API.>

## Patterns and antipatterns

```ts
// Don't: <reason>
<bad code>

// Do
<good code>
```

## Examples

### <Real task, e.g. "Lock an account after 5 failed logins">

```ts sample
<complete working example>
```

## Related

- [<Package or feature>](<relative link>): <how it connects, one line>.
