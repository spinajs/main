---
name: spinajs-write-reviewer
description: Use when writing or changing a reviewer file in .github/reviewers/, the md brief of an agent that checks a pushed PR for rule breaks that lint cannot see - a reviewer for a package, an area or the overall architecture, or review rules for a new feature.
argument-hint: "[area or package]"
---

# Write a reviewer

A reviewer file is the full brief for one agent that checks a pushed PR against the features of one area, such as `http` or
`orm`. That agent is a **hostile reviewer**: it assumes the PR breaks a rule, and looks for the proof. It changes no code.

Guides and skills teach how to write code. A reviewer file says how to **find a break** in code that somebody else wrote. When
a guide already states a rule, link it and add what is missing there: where to look, what a break looks like, what is not one.

Reference files, next to this one:

- [RULES.md](RULES.md): format of a rule, which rules to keep, severity. Read it before step 3.
- [FILES.md](FILES.md): file template, trigger, size limit and split, shared files. Read it before step 5.
- [PROFILE.md](PROFILE.md): where the features, rules and tools are, the areas and the owner decisions. Read it first.

## What to do for the request

| Request | Do |
| --- | --- |
| One area or package | steps 1 to 7 for that area |
| No area given, or "all" | step 1, then propose the order; write the shared files and one area first, and the rest after the user approved that one |
| A feature was added or changed | steps 2 to 7 for that feature only |
| A reviewer missed a break or gave a false alarm | repair the rule (see "Keep it true" in `FILES.md`), then step 7 for that rule |

For several areas, use one visible, named agent per area. First tell the user how many agents there are, what each one does,
how many run at once and how to stop them. Each gets the area and the order to use this skill for steps 1 to 5 and then
report. Steps 6 and 7 stay with you, because they need an agent that did not write the file.

Reviewer files are in `.github/reviewers/`. Change only these, and the area table in `PROFILE.md`. Code, docs
and guides stay as they are: report their mistakes. Commit or push only when the user asks.

## Steps

Each step ends with a condition. Go on only when it is met.

### 1. Find the area

Find the packages in the area table of `PROFILE.md`. For a package that is not there:

- it implements the contract of an existing area: it joins that area, as `fs-s3` joins `fs`;
- it has features of its own that other code uses: propose a new area to the user, and add the row after the approval.

**Done when** every package of the work belongs to one area.

### 2. List every feature

Read for each package of the area; `PROFILE.md` says where each of these is:

1. public exports: every entry point of the package, with its decorators, base classes, services and functions;
2. every docs page: the feature, its options, its extension points;
3. the package guide and the skill for the topic;
4. configuration keys, commands, events, jobs, metrics and migrations that the package ships.

**Done when** every public export and every docs page belongs to a feature on the list.

### 3. Collect rules for each feature

Ask every question for every feature. Most features give a rule for some of them.

| Question | Looks for |
| --- | --- |
| Which ways does the package offer for this job? | all options, and the context in which each fits |
| Is it the right mechanism? | own code where the repository has a decorator, service or base class |
| Is it used as documented? | wrong option, wrong place, wrong order, missing companion |
| Is the input checked? | a value from outside that is used without a type, a schema or a limit |
| What happens on failure? | swallowed error, lost cause, wrong status, half-done work, missing cleanup |
| What leaks? | secrets or user input in logs, replies, events, metric labels |
| What happens twice, or at the same time? | retry, two processes, two requests, two tenants, shared state |
| Is it extended the right way? | a patched or copied class where a documented extension point exists |
| Is it in the right place? | logic in a layer or package that must not know about it |
| Does the change reach further? | other files that must change with it, such as schemas, generators, docs |

The rules come from what the package offers. An example that the user gives shows the kind of rule they want; check it against
the docs like any other rule. It is a decision only when the user says so.

**Done when** every question is answered for every feature, every option of a choice has its context, and every rule names its
source.

### 4. Remove what a tool already catches

Compare with the "Tools" of `PROFILE.md`, as they are on the branch that PRs merge into.

- The tool catches all of it and fails the build: drop the rule.
- The tool catches a part, or only warns: keep the rule for the rest, and name the tool in **Lint covers**.
- A tool could catch it, but none does yet: keep the rule, and report it as a proposed lint rule.

**Done when** no rule repeats a check that fails the build today.

### 5. Write the file

Use the template and the size limit of `FILES.md` and the rule format of `RULES.md`. When `_common.md` is missing, write it
first, as `FILES.md` describes.

**Done when** each feature of step 2 has a section, or a line under "Features without a rule" with the reason, and no file has
more than 500 lines.

### 6. Let another agent check the coverage

Start an agent that did not write the file. Give it the package names, `PROFILE.md` and the finished file, not your feature
list. It repeats step 2 and reports the features, options and documented pitfalls that the file does not cover. It also opens
the source of every rule, and reports each rule whose source does not say what the rule says.

When you cannot start an agent, report this step and the next one as open.

**Done when** each gap is closed or has a reason in the file, and every source supports its rule.

### 7. Try it

Run the finished reviewer as an agent that gets only what it will get in real use: the reviewer file, `_common.md` and a diff.

1. **Planted breaks.** Write a diff with one break for every `block` rule, in code that looks normal otherwise, without comments
   that give it away. Keep it outside the repository. The reviewer must find each break.
2. **Clean code.** Give it the correct code from the docs as a diff. It must report nothing.
3. **Merged PRs.** Run it on three merged PRs of the area. Open each finding in the source and judge it yourself.

The three runs do not depend on each other: start them together. For a missed break, improve **Find**. For a false alarm,
improve **Not a break**. Then repeat only the run that failed.

**Done when** all planted breaks are found, clean code passes, and each finding on the merged PRs is a real break.

## Report

1. The files and their line counts.
2. The features with their rule ids, and the features without a rule.
3. Results of steps 6 and 7, with the numbers: planted and found, false alarms, findings on merged PRs. Say which step was not
   done.
4. Questions to the owner, each with a code example of both options and your recommendation.
5. Proposed lint rules.
6. Mistakes found in docs, guides or skills.
