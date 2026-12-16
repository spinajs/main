---
"@spinajs/authz": minor
---

While a decision tap is registered every top-level decision carries an `id`, allow or deny; the decision log stores its record under that id. A decision served from the L1 or the L2 gets a new id, so two checks never share one. Under the default decision-log mode `'deny'` an allow's id names no record.
