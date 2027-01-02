---
name: refactoring
description: Use when changing the structure of one or more packages without changing what they do - removing duplicates, splitting a class, replacing own code with a framework mechanism - and before writing the brief of an agent that builds or reviews such work.
---

# Refactoring packages

The goal is less code, one mechanism instead of several, and services through DI. Old code under a new name or behind a
wrapper is not a refactoring.

Alone, on one or two packages: do step 1, design what step 3 names, build by [builder.md](builder.md) and skip steps 2
and 5. Then let somebody who did not write the code review it by [reviewer.md](reviewer.md): a fresh agent or a person.
When there is nobody, go through that list yourself and say in the PR body that nobody else did.

## 1. Read and list

First read the root `CLAUDE.md`, the guide of each package and the skills of its topics: they hold the rules that a change
restores. Then read every file of the packages, `test/` included, and search the framework for what can replace own code.
Write one table per package:

| # | Change | Why: broken rule or duplicate, with path:line | Must not break | Replaced by |

With several packages, put the tables side by side and sort by mechanism, not by package: the same job done three times
shows only there. Leave out a change that removes neither a broken rule nor a duplicate.

The owner gets one list of the points, each with what and why, and a separate list of what needs a yes: new packages,
production dependencies, frozen entry points, breaks for apps, packages outside the given list, any change of behaviour.
Build nothing before the answer, except what the owner asked for already.

## 2. Divide the work

- A lane is a list of files with one owner. Split by files, not by topics. `src/` and `test/` of a package can have two
  owners.
- A group is the points of one lane that are reviewed together. A group has one or more branches, each with a pull request
  of its own.
- Order: shared mechanisms first, then the services, then the controllers, then the tests of the old structure.
- Name for each group what it waits for, and its base branch.
- One worktree and one install per lane, kept for all its branches.

## 3. Design where it is risky

A new package, a changed contract, a split of a large class, a break for apps: 20 to 30 lines before the code. Who uses it
today, the new shape, what is deleted, what stays, what breaks, the size. The person or agent that leads the work answers,
and passes on to the owner what needs a yes.

## 4. Build and review

- The prompt of a builder or a reviewer holds the path of its brief, the lines under "Fill in" and the points. Do not copy
  the brief.
- Every group is reviewed before its pull requests open. The reviewer did not write the code and works read only.
- Findings become new commits. The same reviewer looks again, and reads only the repair.
- Open the pull requests in stack order. Say in each body which one comes before it.
- When a branch moves, tell every lane that stands on it, with the commit.

## 5. When several lanes are finished

Merge all finished branches in a throwaway worktree, in the planned order, and run the repository-wide build, lint, `deps`,
`knip` and `check:packages` there. This finds the conflicts in files that every lane touches: lint suppressions, API
snapshots, docs indexes. Each conflict goes to the lane that owns the file. Write down the order for the person who merges.

## Decisions

- Behaviour stays. A change outside the accepted list that would give another answer, or admit or refuse other callers, is
  left out and reported.
- A point that turns out wrong, or costs more than it removes, is not built. Say why with path:line.
- A security fault is reported privately to the owner or the agent that leads, not in a commit, changeset, test, docs page
  or PR. It is not repaired as part of the refactoring.
