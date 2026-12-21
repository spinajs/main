---
"@spinajs/users": patch
---

The shipped `admin` role can manage holders of the shipped `user` and `guest` roles. It got `403 escalation` when it banned, deactivated, deleted, reset the password of, changed the email of or impersonated such an account, because the target rule wants the actor to hold every right of the target, and `user` holds `user:read` and `user:update` on its own row. `admin.users` (which `admin` extends) now holds `user:read` and `user:update` without a condition.

An application that replaced the shipped role list, or that manages accounts through a role of its own (for example the `user-admin` role of the users-http admin screen recipe), adds both grants to that role:

```ts
authz: { rbac: { roles: { 'user-admin': { grants: ['users:read', 'users:update', 'users:delete', 'users:credentials', 'user:read', 'user:update'] } } } }
```

A role that grants `admin` through `AuthzAdmin` must now hold `user:read` and `user:update` too, because AuthzAdmin's guard wants the granter to hold every permission of the role it grants.
