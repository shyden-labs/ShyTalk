// Compile-only stub, so the new tests run red by name before the code exists (plan 6.1 Task 4).
export const PERMISSIONS = ['floor.manage'] as const;
export type Permission = (typeof PERMISSIONS)[number];
export type Role = 'admin';
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = { admin: [] };
export const staffRole: (userId: string, env: { STAFF_ADMINS?: string }) => Role | null = () => null;
export const permissionsOf: (userId: string, env: { STAFF_ADMINS?: string }) => Permission[] = () => [];
export const can: (userId: string, permission: Permission, env: { STAFF_ADMINS?: string }) => boolean = () => false;
