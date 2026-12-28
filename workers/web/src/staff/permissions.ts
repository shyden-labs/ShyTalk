/**
 * Who may use a staff tool (plan 6.1 Task 4, shyden-labs/ShyTalk#77): a member
 * is staff when the environment's `STAFF_ADMINS` secret lists their user id,
 * comma-separated. Ids, never emails, so no personal data sits in
 * configuration. An admin holds every permission; plan 10 adds other roles.
 */

export const PERMISSIONS = ['floor.manage', 'docs.read'] as const;
export type Permission = (typeof PERMISSIONS)[number];
export type Role = 'admin';
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = { admin: PERMISSIONS };

export interface StaffEnv {
  STAFF_ADMINS?: string;
}

export function staffRole(userId: string, env: StaffEnv): Role | null {
  const admins = (env.STAFF_ADMINS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id !== '');
  return admins.includes(userId) ? 'admin' : null;
}

export function permissionsOf(userId: string, env: StaffEnv): Permission[] {
  const role = staffRole(userId, env);
  return role === null ? [] : [...ROLE_PERMISSIONS[role]];
}

export const can = (userId: string, permission: Permission, env: StaffEnv): boolean => permissionsOf(userId, env).includes(permission);
