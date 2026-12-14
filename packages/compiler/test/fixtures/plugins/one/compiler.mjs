import { defineCompilerPlugin } from '@spinajs/compiler-api';

export default defineCompilerPlugin({ name: '@fixture/one', writes: ['queueMessages'], analyze: () => ({ queueMessages: [] }) });
