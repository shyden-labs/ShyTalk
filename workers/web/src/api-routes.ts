/**
 * Every route the Worker answers under `/api/` (shyden-labs/ShyTalk#100), each as `docs/api/openapi.yaml` names it,
 * `{id}` for a path parameter. The contract test (tests/unit/api-contract.test.ts) holds the spec to this list.
 */
import { CLOSED_TESTING_ROUTES } from './api/closed-testing.ts';
import { APP_API_ROUTES } from './app/router.ts';
import { SHYDESK_CALLBACK_PATH } from './moderation/callback-route.ts';
import { ROADMAP_JSON, ROADMAP_LIVE } from './roadmap/routes.ts';
import { STAFF_ROUTES } from './staff/floor-route.ts';

export const API_ROUTES: readonly string[] = [
  ...APP_API_ROUTES,
  ...CLOSED_TESTING_ROUTES,
  ROADMAP_JSON,
  ROADMAP_LIVE,
  SHYDESK_CALLBACK_PATH,
  ...STAFF_ROUTES,
];
