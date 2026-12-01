import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { roadmapWebhookSecret, e2eWebhookSecret } from '../end-to-end/targets.ts';

/**
 * The webhook secret the live roadmap test signs with (shyden-labs/ShyTalk#321 AC3): on CI made from the run's door
 * secret, so the Worker and every Playwright process agree on it; on the phones DEV's own, given by the phone run.
 */

describe('roadmapWebhookSecret', () => {
  it('is the hex SHA-256 of the run’s door secret under its own label, the same in every process', () => {
    const wanted = createHash('sha256').update('shytalk-e2e-roadmap-webhook:door-1').digest('hex');
    expect(roadmapWebhookSecret('door-1')).toBe(wanted);
    expect(roadmapWebhookSecret('door-2')).not.toBe(wanted);
  });
});

describe('e2eWebhookSecret', () => {
  it('takes the phone run’s secret first', () => {
    expect(e2eWebhookSecret({ E2E_ROADMAP_WEBHOOK_SECRET: 'dev-secret', E2E_DOOR_SECRET: 'door-1' })).toBe('dev-secret');
  });

  it('makes the CI run’s from its door secret when no phone secret is given', () => {
    const wanted = createHash('sha256').update('shytalk-e2e-roadmap-webhook:door-1').digest('hex');
    expect(e2eWebhookSecret({ E2E_DOOR_SECRET: 'door-1' })).toBe(wanted);
    expect(e2eWebhookSecret({ E2E_ROADMAP_WEBHOOK_SECRET: '', E2E_DOOR_SECRET: 'door-1' })).toBe(roadmapWebhookSecret('door-1'));
    expect(e2eWebhookSecret({ E2E_DOOR_SECRET: 'door-1' })).toBe(roadmapWebhookSecret('door-1'));
  });

  it.each([{}, { E2E_ROADMAP_WEBHOOK_SECRET: '', E2E_DOOR_SECRET: '' }])('fails naming both settings when neither is set: %j', (env) => {
    expect(() => e2eWebhookSecret(env)).toThrow(
      'neither E2E_ROADMAP_WEBHOOK_SECRET nor E2E_DOOR_SECRET is set: the live roadmap test cannot sign a delivery',
    );
  });

  it('reads the process environment by default', () => {
    const before = { ...process.env };
    process.env.E2E_ROADMAP_WEBHOOK_SECRET = 'from-env';
    try {
      expect(e2eWebhookSecret()).toBe('from-env');
    } finally {
      process.env = before;
    }
  });
});
