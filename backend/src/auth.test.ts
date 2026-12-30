import { describe, expect, it } from 'vitest';
import { hasAdminRole } from './auth';

describe('Firebase role authorization', () => {
  it('accepts the explicit admin boolean claim', () => {
    expect(hasAdminRole({ admin: true } as never)).toBe(true);
  });

  it('accepts the singular admin role claim', () => {
    expect(hasAdminRole({ role: 'admin' } as never)).toBe(true);
  });

  it('accepts the roles array admin claim', () => {
    expect(hasAdminRole({ roles: ['seller', 'admin'] } as never)).toBe(true);
  });

  it('does not elevate ordinary sellers or missing claims', () => {
    expect(hasAdminRole({ role: 'seller' } as never)).toBe(false);
    expect(hasAdminRole(undefined)).toBe(false);
  });
});
