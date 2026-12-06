---
"@spinajs/orm": major
---

A captured update or delete whose key select reads an integer primary key above the safe range as a number (SQLite, MySQL with `supportBigNumbers` off) is refused before it is sent with `InvalidOperation`. Before, the capture confined the statement to the rounded number, so the row the caller's where reached was silently skipped. Statements no observer takes are unchanged.
