import { OidcController } from '../../src/controllers/OidcController.js';

/** What a refusal of a route reads from its controller: the failure page and the env of the validated providers. */
export function controllerFailingTo(failure: string, env?: string): OidcController {
  return Object.create(OidcController.prototype, { Providers: { value: { options: { redirects: { success: '/', failure } }, env } } }) as OidcController;
}
