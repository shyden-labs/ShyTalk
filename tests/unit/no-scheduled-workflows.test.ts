import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withoutYamlComments } from './source-text.ts';

/**
 * Nothing runs on a clock unasked (shyden-labs/ShyTalk#428 AC4; Shyden 2026-10-22). The busy pause reads Cloudflare's
 * usage when a sign-up asks, so no scheduled workflow or Worker cron trigger is added for it. The one schedule that
 * exists, door-count-trigger.yml, was asked for.
 */

const WORKFLOWS = '.github/workflows';
const WRANGLER = 'workers/web/wrangler.json';
const CF_CONFIG = 'workers/web/cloudflare.config.ts';

const scheduled = readdirSync(WORKFLOWS)
  .filter((file) => /\.ya?ml$/.test(file))
  .filter((file) => /^\s*schedule:/m.test(withoutYamlComments(readFileSync(join(WORKFLOWS, file), 'utf8'))))
  .sort();

describe('no clock is added', () => {
  it('has only the schedules that were asked for', () => {
    expect(scheduled).toEqual(['door-count-trigger.yml']);
  });

  it('gives the web Worker no cron trigger, in whichever config it deploys from', () => {
    const wrangler = existsSync(WRANGLER);
    const cf = existsSync(CF_CONFIG);
    expect(wrangler || cf).toBe(true);
    if (wrangler) expect(readFileSync(WRANGLER, 'utf8')).not.toMatch(/"crons"/);
    if (cf) expect(readFileSync(CF_CONFIG, 'utf8')).not.toMatch(/\bcrons\b/);
  });
});
