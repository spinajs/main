# Brief for a builder

Fill in: worktree, base branch, files you own, points to build, command for one test file, where the PR texts go. Who works
alone owns every file of the packages.

Before you start read the root `CLAUDE.md`, the `CLAUDE.md` of each package you edit, and the skills of the topics: always
`using-di`, `using-configuration`, `using-log`, `shared-helpers`. The invariants in a package guide are binding.

## Build

1. One branch per unit, one commit, on top of your previous branch. Each branch is one thing a reader understands, builds
   and passes alone, and keeps the size limit. Deletions count: split large ones.
2. Check the point against the code first. When it is wrong, or costs more than it removes, do not build it and say why.
3. Make sure that a test holds the behaviour before you move code. Write it first when none does.
4. Behaviour stays, apart from what the point says. What would give another answer, or admit or refuse other callers, is
   left out and reported.
5. Delete what you replace and switch every importer in the same branch. No alias, wrapper or re-export stays.
6. Search for every name you removed: packages, tests, `docs/`, READMEs, `CLAUDE.md` files, skills, app templates,
   `.changeset/`. Correct every line that is now false. Delete the lines under "Old patterns" that you removed.
7. Look at the whole class once more: leftover `?.`, `| undefined`, `{ optional: true }`, unused exports, a loose helper that
   only this class uses, a method copied into its callers.
8. Add a changeset when `packages/*/src` changed: `major` when a released name, key or answer goes. After an approved change
   of a frozen entry point build the package, then run `node scripts/api-snapshot.mjs --update`.
9. Lint the packages you touched. Remove suppressions whose error is gone; add none.

## Limits

- A file of another owner: only what a removed name forces, such as an import. More than that: stop and report it.
- Not without a yes: a production dependency, a frozen entry point, a package outside the list.
- A unit that waits for another branch: say so and go on with the next one.
- Commit; push only when you are told to. Repairs after a review are new commits.
- No `git stash`: all worktrees of a repository share one list. In a merge, no `--ours` or `--theirs` for a whole file: it
  drops what the other side changed.
- A refused call is not done another way. Report it.
- A security fault: do not repair it and do not write about it. Two lines in your last message.

## Hand over

Write the PR text with the branch: which rule was broken or what was written twice (path:line), what changed, what changes
for others, what you searched for in the framework, new test-only dependencies, tests with real numbers, what was not run,
the branch that comes before. Write "unchanged" only for what you compared.

Report after each group, at most 12 lines: branches in merge order with commit and lines, points left out and why, what was
not run, doubts.
