import { packageLibDir } from '@spinajs/util';

const customFieldsHttp = {
  system: { dirs: { controllers: [packageLibDir('custom-fields-http', 'controllers')] } },
  authz: { permissions: { 'custom-fields.definition:read': {}, 'custom-fields.definition:write': {} } },
};

export default customFieldsHttp;
