import 'mocha';
import { runBehaviour } from '@spinajs/authz-testing';

import { httpHarness } from './support/http-harness.js';

runBehaviour(['B02.http', 'B10.http', 'B17.http', 'B23.http', 'B25.http', 'B38.http', 'B41.http', 'B47.http', 'B48.http'], () => httpHarness(), { strict: true });
