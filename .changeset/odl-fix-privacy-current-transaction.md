---
"@spinajs/privacy": patch
---

`erase()` finds a caller's open transaction through `driver.Transactions.Current`; the driver no longer has `CurrentTransaction`.
