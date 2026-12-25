// The schema requires an algorithm and has no default for it: a combine section without one is refused, not guessed.
const authz = {
  authz: {
    combine: { default: { algorithm: 'deny-overrides' } },
  },
};

export default authz;
