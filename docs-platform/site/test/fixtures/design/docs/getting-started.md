# Getting started

**From an empty folder to a tested API.**

Five commands take you from nothing to a running SpinaJS API. After that you repeat one loop for every change: build, doctor, test.

## Requirements

- Node.js 22 or later.
- npm, pnpm or Yarn.
- Docker, only for `--db postgres` or `--db mysql`.

## Create an app

```sh
npm create spinajs@latest my-app
```

In a terminal it asks for every value you did not give as a flag:

| Question | Default |
| --- | --- |
| Project directory | `spinajs-app` |
| Template | `api` |
| Package manager | the one running the command |

> [!TIP]
> Give the flags and `--yes` to create an app without a question.

## Add a route

Write a [controller](http/02-controllers-and-routing.md), then build and start the app.

## Next steps

- [Examples](examples/README.md): one short sample per part.
- [What is new in 4.x](whats-new-4.0.md).
