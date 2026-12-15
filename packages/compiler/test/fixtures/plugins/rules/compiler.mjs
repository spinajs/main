import { defineCompilerPlugin, diagnostic } from '@spinajs/compiler-api';

export default defineCompilerPlugin({
  name: '@fixture/rules',
  doctorRules: [{ code: 'FIX900', describe: 'an app without models', run: (manifest) => (manifest.models.length === 0 ? [diagnostic('FIX900', 'warning', 'the app has no models')] : []) }],
});
