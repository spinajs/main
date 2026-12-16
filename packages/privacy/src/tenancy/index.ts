// The whole package, so this subpath alone registers the privacy service. TenantPersonalDataScope registers after
// NoPersonalDataScope in any case: its module imports the one that declares the default.
import '../index.js';

export { TenantPersonalDataScope } from './scope.js';
