export default {
  authz: {
    models: ['RbacModel'],
    permissions: {
      'todo:list': {},
      'todo:create': {},
      // AuthzAdmin checks it when users.create() grants a role, also as SYSTEM (rbac:user-create -r).
      'authz:assignments.manage': {},
    },
    rbac: {
      roles: {
        member: { grants: ['todo:list', 'todo:create'] },
      },
    },
    admin: { backend: 'DbAuthzAdminBackend' },
  },
};
