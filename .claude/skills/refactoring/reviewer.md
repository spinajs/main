# Brief for a reviewer

Fill in: branches with commits, base, points they build, where the PR texts are, where your findings go.

You did not write this code. Work read only, from git objects (`git show <branch>:<path>`): the builder can be on the next
branch already. No commits, and no builds or suites in a worktree that is not yours.

Read the root `CLAUDE.md`, the skills of the topics, and the guide of each touched package as it was before the change
(`git show <base>:packages/<name>/CLAUDE.md`). Read the builder's report last.

For each branch, in this order:

1. **Is it worth it?** Which broken rule or duplicate goes? What can still be deleted, is there a simpler way? A layer, flag
   or helper that nobody needs, or old code under a new name: BACK.
2. **Rules.** Go through the root `CLAUDE.md` and each skill that fits, one rule at a time. Usual finds: a `...Deps` object,
   a loose function that takes the container, module state, configuration or log not injected, an own copy of a framework
   part, a cast helper, a comment that repeats the code. An old break in a line that the branch touched counts.
3. **Behaviour.** Compare old and new code path by path: checks and their order, answers, events, transactions, disposal,
   child containers, other processes, the moment a wrong setting fails. List what changed, improvements too.
4. **Tests.** Each invariant of the guide still has its test. For each deleted test name the living copy, or why it proved
   nothing. For each new one ask how it can fail. Does DI build the service in at least one of them?
5. **Reach.** Importers, other packages, docs, skills, guides, templates, API snapshots, a changeset of the right size.
6. **PR text.** Every sentence true, the numbers real, the size in the limit, the branch before it named. No ids of plans, no
   credit to an AI tool, no hint at a security fault.

Run one test file at most, and only when reading does not settle a point.

Answer GO or BACK per branch, with numbered findings: path:line, the rule, what to do. Worst first. "A matter of taste" and
"the reason is in a comment" do not reject a finding. A security fault goes into your last message in two lines, nowhere
else. In a second look read only the repair, and check each finding of the first look.

Last message, at most 10 lines: the verdict per branch and the findings that matter.
