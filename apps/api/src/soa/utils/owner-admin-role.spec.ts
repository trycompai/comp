import { hasOwnerOrAdminRole } from './owner-admin-role';

describe('hasOwnerOrAdminRole', () => {
  it.each(['owner', 'admin', 'admin,auditor', 'auditor, owner'])(
    'accepts built-in role string %s',
    (role) => {
      expect(hasOwnerOrAdminRole(role)).toBe(true);
    },
  );

  it.each([
    'Risk owner',
    'Vendor admin',
    'administrator',
    'co-owner',
    'Admin',
    'employee,Risk owner',
    '',
    null,
  ])('rejects %s', (role) => {
    expect(hasOwnerOrAdminRole(role)).toBe(false);
  });
});
