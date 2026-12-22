## Shared helpers

Before writing a small helper (type guard, string, array, object, date, crypto, async or error helper), or when
replacing a local copy with a shared one, use the `shared-helpers` skill.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- When graphify-out/graph.json exists, run `graphify query "<question>"` before your first grep, search or source-file read for a codebase question, and put this rule in every subagent prompt that explores code. Read raw files only for lines the graph or an earlier read already located. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- graphify-out/ is local only and git-ignored: never commit it. Build it with `graphify update .` (AST-only, no API cost) when it is missing, and rerun that after modifying code. The `.githooks/pre-push` hook also rebuilds it in the background on every push.
