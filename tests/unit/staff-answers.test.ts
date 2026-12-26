import { describe, expect, it } from 'vitest';
import { accessState, floorMessage } from '../../apps/web/src/staff/answers.ts';

/**
 * What the staff floor page says for each staff API answer (plan 6.1 Task 4,
 * shyden-labs/ShyTalk#77 AC4). Only a 200 may say a floor was set; a lower
 * floor names the current one so "Set it anyway" can be offered; anything
 * unexpected, a lost connection included, reads as a failure.
 */

describe('accessState', () => {
  it('opens the page for a member holding floor.manage', () => {
    expect(accessState(200, { permissions: ['floor.manage'] })).toBe('allowed');
  });

  it('tells a signed-in member without floor.manage that only staff may use it', () => {
    expect(accessState(200, { permissions: [] })).toBe('notAllowed');
  });

  it('reads a 200 whose body is not a permissions list as a failure', () => {
    expect(accessState(200, null)).toBe('failed');
    expect(accessState(200, { permissions: 'floor.manage' })).toBe('failed');
  });

  it.each([
    [401, 'signedOut'],
    [403, 'notAllowed'],
    [500, 'failed'],
    [503, 'failed'],
    [0, 'failed'],
  ] as const)('answers %i with %s', (status, state) => {
    expect(accessState(status, null)).toBe(state);
  });
});

describe('floorMessage', () => {
  it('says the floor was set only on a 200', () => {
    expect(floorMessage(200, { platform: 'android', version: '1.10.0' })).toEqual({ message: 'saved' });
  });

  it('names the current floor when the new one is lower', () => {
    expect(floorMessage(409, { error: 'floor_lower', current: '1.10.0' })).toEqual({ message: 'lower', current: '1.10.0' });
  });

  it('reads a 409 that names no current floor as a failure', () => {
    expect(floorMessage(409, { error: 'floor_lower' })).toEqual({ message: 'failed' });
    expect(floorMessage(409, null)).toEqual({ message: 'failed' });
  });

  it.each([
    [400, 'invalid'],
    [401, 'signedOut'],
    [403, 'notAllowed'],
    [500, 'failed'],
    [0, 'failed'],
  ] as const)('answers %i with %s', (status, message) => {
    expect(floorMessage(status, null)).toEqual({ message });
  });
});
