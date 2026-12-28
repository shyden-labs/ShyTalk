import { describe, it, expect } from 'vitest';
import { can, permissionsOf, PERMISSIONS, ROLE_PERMISSIONS, staffRole } from '../../workers/web/src/staff/permissions.ts';

/**
 * Who may use a staff tool (plan 6.1 Task 4, shyden-labs/ShyTalk#77 AC3): a
 * member is staff when the environment's `STAFF_ADMINS` secret lists their
 * user id (ids, never emails, so no personal data sits in configuration). An
 * admin holds every permission; plan 10 adds the other roles.
 */

describe('staff permissions', () => {
  it('has the floor and the API docs until plan 10', () => {
    expect(PERMISSIONS).toEqual(['floor.manage', 'docs.read']);
  });

  it('lets an admin read the API docs (shyden-labs/ShyTalk#100)', () => {
    expect(can('u1', 'docs.read', { STAFF_ADMINS: 'u1' })).toBe(true);
  });

  it('keeps the API docs from a member who is not staff', () => {
    expect(can('u2', 'docs.read', { STAFF_ADMINS: 'u1' })).toBe(false);
  });

  it('gives an admin every permission', () => {
    expect(ROLE_PERMISSIONS.admin).toEqual(PERMISSIONS);
  });

  it('reads an admin from the listed ids, spaces around them ignored', () => {
    expect(staffRole('u2', { STAFF_ADMINS: ' u1 , u2' })).toBe('admin');
  });

  it('finds no role for an id the list lacks', () => {
    expect(staffRole('u3', { STAFF_ADMINS: 'u1,u2' })).toBeNull();
  });

  it('finds no role when the list is unset', () => {
    expect(staffRole('u1', {})).toBeNull();
  });

  it('finds no role when the list is empty, even for an empty id', () => {
    expect(staffRole('', { STAFF_ADMINS: '' })).toBeNull();
    expect(staffRole('', { STAFF_ADMINS: ' , ' })).toBeNull();
  });

  it('matches whole ids, never part of one', () => {
    expect(staffRole('u1', { STAFF_ADMINS: 'u10,xu1' })).toBeNull();
  });

  it('lists an admin’s permissions, and none for a member', () => {
    expect(permissionsOf('u1', { STAFF_ADMINS: 'u1' })).toEqual(['floor.manage', 'docs.read']);
    expect(permissionsOf('u9', { STAFF_ADMINS: 'u1' })).toEqual([]);
  });

  it('says whether a member may do a thing', () => {
    expect(can('u1', 'floor.manage', { STAFF_ADMINS: 'u1' })).toBe(true);
    expect(can('u9', 'floor.manage', { STAFF_ADMINS: 'u1' })).toBe(false);
  });
});
