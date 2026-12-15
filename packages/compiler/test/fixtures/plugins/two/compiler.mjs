import { defineCompilerPlugin } from '@spinajs/compiler-api';

export default defineCompilerPlugin({ name: '@fixture/two', reads: ['queueMessages'] });
