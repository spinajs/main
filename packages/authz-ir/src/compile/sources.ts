import type { IRFragment } from './merge.js';

/**
 * DI token of the IR fragments no model contributes, such as the scope chain of a resource adapter's refs
 * (`@spinajs/authz-fs`). `compileDomainPolicy` of `@spinajs/authz-orm` merges the fragment of every registration.
 */
export abstract class IRFragmentSource {
  abstract fragment(): IRFragment;
}
