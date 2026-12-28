import { describe, it, expect, vi } from 'vitest';
import type { Linter } from 'eslint';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The lint config (shyden-labs/repo-template#61, shared since shyden-labs/repo-template#391 as
 * `@shyden-labs/eslint-config`): the package's settings, with ShyTalk adding only its ignores and
 * the Astro config's default project, and loosening nothing. The package loads typescript-eslint,
 * about half a second of CPU, over a unit file's budget, so it is stood in here; CI's lint step
 * runs the real one over the whole tree.
 */

const STAND_IN: Linter.Config = { name: 'shared settings (stand-in)', rules: { 'stand-in-rule': 'error' } };
const SHARED = [STAND_IN];
const shyden = vi.hoisted(() => vi.fn());
vi.mock('@shyden-labs/eslint-config', () => ({ default: shyden }));
shyden.mockReturnValue(SHARED);

const { default: config } = await import('../../eslint.config.js');
// The unit config clears mocks before each test, so the call is read once the config has loaded.
const calls = [...shyden.mock.calls];
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const sharedAt = config.indexOf(STAND_IN);
const own = config.filter((c) => !SHARED.includes(c));

describe('eslint.config.js', () => {
  it('starts from the shared settings, rooted at the repository', () => {
    expect([calls, sharedAt >= 0]).toEqual([[[{ tsconfigRootDir: ROOT }]], true]);
  });

  it('leaves out only generated folders and the private, git-ignored working folder', () => {
    expect(own.flatMap((c) => (Object.keys(c).length === 1 ? (c.ignores ?? []) : []))).toEqual([
      'coverage/',
      'node_modules/',
      '.superpowers/',
      'apps/web/dist/',
      'apps/web/.astro/',
    ]);
  });

  it('lints the Astro config under a default project, after the shared settings so it applies', () => {
    const at = config.findIndex((c) => c.languageOptions?.parserOptions !== undefined);
    expect([own.map((c) => c.languageOptions?.parserOptions).filter((p) => p !== undefined), at > sharedAt]).toEqual([
      // The Astro config sits outside tsconfig (its import pulls in browser-typed declarations),
      // so the project service lints it under a default project rather than skipping it.
      [{ projectService: { allowDefaultProject: ['apps/web/astro.config.mjs'] }, tsconfigRootDir: ROOT }],
      true,
    ]);
  });

  it('loosens nothing: no rule, option or file scope of its own', () => {
    expect(own.filter((c) => c.rules !== undefined || c.linterOptions !== undefined || c.files !== undefined)).toEqual([]);
  });

  it('formats with the shared Prettier settings', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { prettier?: unknown };
    expect(pkg.prettier).toBe('@shyden-labs/eslint-config/prettier');
  });
});
