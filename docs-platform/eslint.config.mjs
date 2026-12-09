import js from '@eslint/js';
import astro from 'eslint-plugin-astro';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import { builtinModules } from 'node:module';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores(['**/node_modules/', '**/dist/', '**/.astro/', '**/.cache/', '**/.stage/', 'mcp/.wrangler/']),
  {
    files: ['**/*.{ts,mts}'],
    extends: [js.configs.recommended, tseslint.configs.strictTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/no-unsafe-type-assertion': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  {
    files: ['**/*.{js,mjs}'],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['**/*.astro'],
    extends: [astro.configs.recommended],
  },
  {
    files: ['core/src/**/*.ts'],
    rules: {
      'no-restricted-imports': 'off',
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: builtinModules.map((name) => ({ name, message: 'core is runtime-neutral: no Node APIs (C8).' })),
          patterns: [
            { regex: '^(node|cloudflare):', message: 'core is runtime-neutral: no Node or Workers APIs (C8).' },
            {
              group: [
                '@modelcontextprotocol/server/stdio',
                '@modelcontextprotocol/node',
                '@hono/*',
                'tsx',
                'tsx/*',
                'wrangler',
                '@docs-platform/local',
                '@docs-platform/local/*',
                '@docs-platform/mcp',
                '@docs-platform/mcp/*',
              ],
              message: 'core is runtime-neutral: host packages belong in local/ or mcp/ (C8).',
            },
            {
              group: ['@docs-platform/model/files', '@docs-platform/model/build-index'],
              allowTypeImports: true,
              message: 'The index builder reads the filesystem; core may import its types only.',
            },
          ],
        },
      ],
      'no-restricted-globals': ['error', 'process', 'Buffer', 'require', '__dirname', '__filename', 'global', 'setImmediate'],
      'no-console': 'error',
    },
  },
);
