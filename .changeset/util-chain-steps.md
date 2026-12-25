---
"@spinajs/util": major
---

The chain combinators and the type `ChainStep` are removed. An `async` function with `await` does the same. `_concurrent`, `MaybePromise` and `Constructor` stay. Migration: `_chain`, `_pipe`, `_use` and `_tap` become statements of an `async` function that `await` each step; `_map(cb)(list)` becomes `Promise.all(list.map((x) => cb(x)))` (`list.map(cb)` would also pass the index), `_zip(f, g)(v)` becomes `Promise.all([f(v), g(v)])` and `_all()(list)` becomes `Promise.all(list)`; `_race(f, g)(v)` becomes `Promise.race([f(v), g(v)])`; `_filter(p)(list)` becomes `const keep = await Promise.all(list.map((x) => p(x)))` and `list.filter((_, i) => keep[i])`; `_reduce` and `_sequence` become `for ... of` with `await`; `_batch(n)(list)` becomes `chunk(list, n)`.
