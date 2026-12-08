---
"@spinajs/orm": major
---

A relation sub-query of `whereExist()` / `whereNotExists()` nested in one of its own table takes a free alias: `<table>_exists2`, `<table>_exists3`, ..., not used by the queries it is nested in up to the nearest join, and a many-to-many target joined inside a join of the same model joins as `$Model2$`. A self relation written inside its own `whereExist()` callback correlated the inner sub-query with itself (`items_exists.Id = items_exists.parent_id`): the inner condition never held.

What an application sees: `whereNot(function () { this.whereExist('Parent', function () { this.whereExist('Parent', function () { this.where('a', 1); }); }); })` returned every row (on the test fixture 1, 2, 3, 5, 7, 8 where 1, 2, 7, 8 is right), and the un-negated form returned none; both return the rows they read as now. A query that ran returns other rows, so the change is major. A relation sub-query that is not nested in one of its own table compiles to the same SQL as before. The `InvalidArgument` for a relation column or a relation object inside a sub-query of its own table is gone: such a chain nests a sub-query of its own.
