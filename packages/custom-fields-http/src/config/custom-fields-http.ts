import { packageLibDir } from '@spinajs/util';

// `tenant`: an app whose tenants have definitions of their own checks them at the tenant of the request.
const types = ['custom-fields.definition', 'tenant'];

const customFieldsHttp = {
  system: { dirs: { controllers: [packageLibDir('custom-fields-http', 'controllers')] } },
  authz: { permissions: { 'custom-fields.definition:read': { types }, 'custom-fields.definition:write': { types } } },
};

export default customFieldsHttp;
