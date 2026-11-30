---
"@spinajs/orm-http": major
---

`.filter()` called from code refuses a plain filter column without a value or with `null` where it took a value, with `InvalidArgument` (`400`). An operator that takes a value, without `Value` or with `Value: undefined`, throws `Operator '<op>' for column '<column>' requires a value, got: undefined` (code `VALUE_REQUIRED`), the message a custom query column already gets. Before, `like` / `b-like` / `e-like` searched the text `undefined` (`null` for a `null` value), `regexp` compiled to `column = 'regexp'`, and `in` / `nin` / `in-set` / `nin-set` threw a `TypeError` (a 500). `like`-family and `regexp` filters now refuse `null` as no string, and list filters refuse it as no array. `@Filter()` already refused all of these with its schema and is unchanged; `eq` / `neq` with `null`, an empty string, real values and the valueless operators are unchanged. Breaking: a call from code that ran before now throws; check the value before building the entry.
