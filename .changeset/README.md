# Changesets

Every PR that changes `packages/*/src` adds a changeset: run `npx changeset`, pick the bump
type (all `@spinajs/*` packages are versioned in lockstep) and commit the generated file.

The weekly release workflow collects pending changesets into a "version packages" PR.

A minor or major release needs its What's new page, `docs/whats-new-X.Y.md`, before that PR is merged. The `release-docs`
skill (`.claude/skills/release-docs/`) describes how to prepare it.
