const WRITES = new Set(['update', 'destroy']);
const DRIVER_WRITES = new Set(['update', 'del', 'insert']);
const TABLE = new Set(['in', 'from', 'into']);
const STARTS = new Set(['then', 'catch', 'finally', 'execute']);

/** `A.b(1).c()` as its root `A` and its calls `b(1)`, `c()`. */
function chainOf(node) {
  const calls = [];
  while (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
    calls.unshift({ name: node.callee.property.name, args: node.arguments });
    node = node.callee.object;
  }
  return { root: node, calls };
}

/** A query runs when it is awaited. `no-floating-promises` does not see one, because a builder is not a Promise. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { floating: 'This query is never sent: a query builder runs when it is awaited. Write `await`, or return it.' },
  },
  create: (context) => ({
    ':matches(ExpressionStatement, ExpressionStatement > UnaryExpression[operator="void"]) > CallExpression': (node) => {
      const { root, calls } = chainOf(node);
      if (calls.length === 0 || calls.some(({ name }) => STARTS.has(name))) return;
      const [first] = calls;
      // `RunModel.destroy(1)`; a builder somebody holds has a lower-case name, and adding a condition to it is no fault.
      const onModel = root.type === 'Identifier' && /^[A-Z]/.test(root.name) && WRITES.has(first.name);
      // `driver.del().from('run')`; only the driver's own methods take no argument.
      const onDriver = DRIVER_WRITES.has(first.name) && first.args.length === 0 && calls.some(({ name }) => TABLE.has(name));
      if (onModel || onDriver) context.report({ node, messageId: 'floating' });
    },
  }),
};
