# Agent instructions

[CLAUDE.md](CLAUDE.md) holds the rules of this repository for every agent and tool. Read all of it before any work.

If your tool does not load these files by itself, open them:

- **Before you use or write something:** follow "Use what the framework has" in `CLAUDE.md`. It is the main rule.
- **Before you use a SpinaJS feature:** `.claude/skills/<name>/SKILL.md`. "Package guides" in `CLAUDE.md` says which one
  fits which task. Its rules are binding.
- **Before a refactoring, or a brief for another agent that builds or reviews one:**
  `.claude/skills/refactoring/SKILL.md`, with the briefs next to it.
- **Before you edit a package:** `packages/<name>/CLAUDE.md`; when there is none, `docs/<name>/`.

For every agent you start follow "Briefs for other agents" in `CLAUDE.md`: name the sections, and copy their text only when
the agent cannot read this repository.
