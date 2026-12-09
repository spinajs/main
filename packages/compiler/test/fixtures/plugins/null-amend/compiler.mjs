import { defineCompilerPlugin } from '@spinajs/compiler-api';

// Plain JavaScript: nothing stops an amend from returning something that is no entry.
export default defineCompilerPlugin({ name: '@fixture/null-amend', amend: { models: () => null } });
