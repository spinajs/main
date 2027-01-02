const methodOf = (node, name) => node.body.body.find((m) => m.type === 'MethodDefinition' && m.key.name === name);

/** `migrate-down` reports success for a migration whose down() does nothing or less than up() did. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      missing: 'This migration has its own up() and no down(). Undo up() in down(), or reject there with NotSupported of @spinajs/exceptions.',
      empty: 'migrate-down reports success and changes nothing. Undo up(), or reject with NotSupported of @spinajs/exceptions and the reason. When nothing is left to undo, say why in a comment.',
      kept: 'up() creates the table {{table}} and down() does not drop it.',
    },
  },
  create({ report, sourceCode }) {
    const tables = (method, call) => Array.from(sourceCode.getText(method).matchAll(new RegExp(`\\.${call}\\(\\s*([^,)]+)`, 'g')), (m) => m[1].trim());

    return {
      'ClassDeclaration:has(> Decorator[expression.callee.name="Migration"])'(node) {
        const up = methodOf(node, 'up');
        const down = methodOf(node, 'down');
        if (!up) return;
        if (!down) return report({ node: up, messageId: 'missing' });

        const { body } = down.value;
        if (body.body.length === 0) {
          // The TODO is the one that `spinajs migrate-create` writes.
          const comments = [...sourceCode.getCommentsBefore(down), ...sourceCode.getCommentsInside(body)];
          if (comments.length === 0 || comments.some(({ value }) => value.includes('TODO'))) report({ node: down, messageId: 'empty' });
          return;
        }

        const created = tables(up, 'createTable');
        const dropped = tables(body, 'dropTable');
        // A name that up() does not use is a loop variable: the drops cannot be compared one by one.
        if (/\bthrow\b|Promise\.reject/.test(sourceCode.getText(body)) || dropped.some((name) => !created.includes(name))) return;
        for (const table of created.filter((name) => !dropped.includes(name))) report({ node: down, messageId: 'kept', data: { table } });
      },
    };
  },
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authz-replay/src/migrations/AuthzStateTrail_2026_11_25_01_00_00.ts': 1,
};
