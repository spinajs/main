export default {
  authz: {
    models: ['RbacModel'],
    permissions: {
      'todo:list': {},
      'todo:create': {},
    },
    rbac: {
      roles: {
        member: { grants: ['todo:list', 'todo:create'] },
      },
    },
  },
};
