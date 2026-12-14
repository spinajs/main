# authz-orm recipes

Task-first guides to authorization on ORM models: filtered lists, checks before writes, ownership, grants on a resource tree, and keeping that tree right through moves, deletes and imports.

| Recipe | Use it when |
| --- | --- |
| [List only the rows the caller may see](01-list-only-the-rows-the-caller-may-see.md) | Lists, searches and bulk writes must respect each caller's grants, with per-row action flags in the same query |
| [Check a row before you create, change or delete it](02-check-a-row-before-you-change-it.md) | A service or route writes one record, creates one under a parent, or moves one |
| [Let users work on the rows they own](03-let-users-work-on-the-rows-they-own.md) | Users edit their own records, or a column names an assignee or approver who gets access |
| [Grant access on a project and reach every row below it](04-grant-on-a-parent-and-reach-every-row-below.md) | Data is a tree and roles are given on containers, stored in your database |
| [Move, delete and import rows without breaking access](05-move-delete-and-import-rows.md) | Rows move between parents, containers with grants are deleted, or data arrives through raw SQL |
