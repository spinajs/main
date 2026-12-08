---
"@spinajs/orm": patch
---

A sort on a column of the joined model set in a join's query callback (`leftJoin(Client, cb, function () { this.order('Name'); })`) orders by the joined table's column. It threw `Cannot order by Name, column does not exist on model <Parent>`, or, when the parent had a column of that name, ordered by the parent's column. A join inside a belongs-to populate callback names its nested alias (`$Order.Client$`).
