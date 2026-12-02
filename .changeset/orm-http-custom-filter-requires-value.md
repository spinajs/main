---
"@spinajs/orm-http": major
---

A filter on a column with a custom `query` function and an operator that takes a value (`eq`, `neq`, `like`, `in`, ...) but no `Value` is refused with `InvalidArgument` (`Operator '<op>' for column '<column>' requires a value, got: undefined`, code `VALUE_REQUIRED`, a `400`) before the function runs, as a plain column already was. Before, the function ran with `undefined`: a `neq` exclusion list excluded nothing and listed every row (users-http's `Role` filter listed every user), and a `like` searched for the text `undefined`. `isnull`, `notnull`, `exists` and `n-exists` still run the function without a value, and `null`, `''` and any other value still reach it as sent. Breaking: a request without `Value` for such a column, which used to return rows, now answers 400; send the value, or use a valueless operator.
