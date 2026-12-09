import { join } from 'node:path';

export default {
  system: {
    cli: {
      // The spinajs bin loads only the config files; importing the built app registers the driver, the models and the packages whose migrations migrate-up applies.
      imports: [join(process.cwd(), 'lib', 'app.js')],
    },
  },
};
