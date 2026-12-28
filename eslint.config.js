/**
 * Lint every code file with Shyden Labs' shared settings, `@shyden-labs/eslint-config`
 * (shyden-labs/repo-template#61, shared since shyden-labs/repo-template#391): typescript-eslint's strict,
 * type-checked rules; a finding or an unused disable comment fails `npm run lint`, which runs with no
 * warnings allowed. ShyTalk only adds to them, never loosening one.
 */
import shyden from '@shyden-labs/eslint-config';
import { defineConfig } from 'eslint/config';

export default defineConfig(
  // .superpowers/ is the git-ignored private working folder: never committed, so never linted.
  // apps/web/dist/ and apps/web/.astro/ are the site's build output and generated types.
  { ignores: ['coverage/', 'node_modules/', '.superpowers/', 'apps/web/dist/', 'apps/web/.astro/'] },
  shyden({ tsconfigRootDir: import.meta.dirname }),
  {
    languageOptions: {
      parserOptions: {
        // The Astro config is outside tsconfig (its import pulls in browser-typed declarations),
        // so it is linted under a default project rather than skipped.
        projectService: { allowDefaultProject: ['apps/web/astro.config.mjs'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
);
