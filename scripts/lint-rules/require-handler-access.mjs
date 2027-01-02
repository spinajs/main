import authz from '@spinajs/eslint-plugin-authz';

/** The plugin only warns; a job that ships in a package says which permission it needs, or why it needs none. */
export const rule = authz.rules['require-handler-access'];
