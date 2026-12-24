# TimeSpan

Status: New in 4.0

`TimeSpan` is an immutable duration stored as milliseconds. Every operation returns a new instance.

## How it works

1. Create a span with a factory, the constructor or `TimeSpan.parse(value)`.
2. Read it, combine it with arithmetic, compare it or format it.
