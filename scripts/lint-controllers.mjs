import { ROUTE_DECORATORS } from '@spinajs/eslint-plugin-authz';

/** Replies that refuse nothing. */
export const SUCCESS_REPLIES = new Set(['Ok', 'Created', 'AcceptedResponse', 'NoContent']);

export const decoratorName = ({ expression }) => (expression.callee ?? expression).name;

export const isAction = (node) => node.type === 'MethodDefinition' && node.decorators.some((d) => ROUTE_DECORATORS.has(decoratorName(d)));

export const isController = (node) => node.type === 'ClassDeclaration' && (/Controller(Base)?$/.test(node.superClass?.name) || node.body.body.some(isAction));
