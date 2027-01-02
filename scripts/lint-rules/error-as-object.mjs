const LEVELS = new Set(['trace', 'debug', 'info', 'success', 'warn', 'warnOnce', 'error', 'fatal', 'security']);

// (err as Error), err!, a?.b
const plain = (node) => (/^(TSAsExpression|TSNonNullExpression|ChainExpression)$/.test(node?.type) ? plain(node.expression) : node);
const nameOf = (node) => (node.type === 'MemberExpression' ? node.property.name : node.name);

/** A message alone loses the class, code, cause and stack of the error, and it may hold text from outside. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      object: "Log the error itself: this.Log.warn(err, 'text') or this.Log.warn({ id, error: err }, 'text'). As text, or under another key than `error`, it loses its stack and code.",
      classOnly: 'Here only the class of an error is logged, its message can echo a credential: { errorClass: errorClassOf(err) } with errorClassOf from @spinajs/exceptions.',
    },
  },
  create(context) {
    const isCaught = (node) => {
      for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
        const variable = scope.set.get(node.name);
        if (variable) return variable.defs[0]?.type === 'CatchClause';
      }
      return false;
    };
    const isError = (wrapped) => {
      const node = plain(wrapped);
      return node?.type === 'Identifier' && (/^(err|error|\w+(Err|Error))$/.test(node.name) || isCaught(node));
    };
    /** err.message, String(err), `${err}`, or an expression that gives one of them. */
    const isErrorText = (wrapped) => {
      const node = plain(wrapped);
      switch (node?.type) {
        case 'MemberExpression':
          return /^(message|stack)$/.test(node.property.name) && isError(node.object);
        case 'CallExpression':
          return /^(String|errorMessage)$/.test(node.callee.name) && isError(node.arguments[0]);
        case 'ConditionalExpression':
          return isErrorText(node.consequent) || isErrorText(node.alternate);
        case 'LogicalExpression':
          return isErrorText(node.left) || isErrorText(node.right);
        case 'BinaryExpression':
          return [node.left, node.right].some((part) => isErrorText(part) || isError(part));
        case 'TemplateLiteral':
          return node.expressions.some((part) => isErrorText(part) || isError(part));
        default:
          return false;
      }
    };
    const isErrorField = ({ key, value }) => key?.name === 'error' && isError(value);
    const isBadField = (field) => field.type === 'Property' && (isErrorText(field.value) || (isError(field.value) && !isErrorField(field)));

    return {
      "CallExpression[callee.type='MemberExpression']"({ callee, arguments: args }) {
        if (!LEVELS.has(callee.property.name) || !/log(ger)?$/i.test(nameOf(plain(callee.object)) ?? '')) return;
        const fields = args.flatMap((arg) => plain(arg).properties ?? []);
        if (args.some(isError) || fields.some(isErrorField)) return;
        const bad = fields.find(isBadField) ?? args.find(isErrorText);
        if (bad) context.report({ node: bad, messageId: /packages[\\/]authn/.test(context.filename) ? 'classOnly' : 'object' });
      },
    };
  },
};

export const ignores = ['packages/{internal-logger,log,log-common}/src/**'];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authn-oidc/src/token/logout-token.ts': 1,
  'packages/email-verification-dynamodb/src/index.ts': 1,
  'packages/email-verification/src/lists.ts': 1,
  'packages/email-verification/src/service.ts': 3,
  'packages/email-verification/src/sync.ts': 1,
  'packages/email-verification/src/verifiers/dns.ts': 1,
  'packages/email-verification/src/verifiers/http.ts': 1,
  'packages/email-verification/src/verifiers/rdap.ts': 1,
  'packages/orm-cli/src/cli/MigrateUp.ts': 1,
  'packages/orm/src/orm.ts': 1,
  'packages/scheduler/src/emit/emit.ts': 1,
  'packages/scheduler/src/run/RunContext.ts': 2,
  'packages/scheduler/src/signals.ts': 2,
  'packages/scheduler/src/store/DefinitionSync.ts': 1,
  'packages/scheduler/src/store/ScheduleInstances.ts': 1,
  'packages/scheduler/src/tracking/ErrorTracker.ts': 1,
  'packages/tenancy-http/src/socket.ts': 1,
  'packages/users-http/src/services/AccountGuard.ts': 1,
};
