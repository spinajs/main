# Changesets

Every PR that changes `packages/*/src` adds a changeset: run `npx changeset`, pick the bump
type (all `@spinajs/*` packages are versioned in lockstep) and commit the generated file.

A release takes two manual runs of the `release` workflow with `confirm: publish`: the first collects the pending
changesets into a "version packages" PR, the second, after that PR is merged, publishes to npm and creates the GitHub
Release `vX.Y.Z`.
