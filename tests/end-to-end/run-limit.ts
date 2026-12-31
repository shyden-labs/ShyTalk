/**
 * How long one browser's end-to-end run may take before Playwright stops it (shyden-labs/ShyTalk#770), and the
 * minutes CI's browser job keeps for its other steps. Measured 2026-12-30: the suite takes 4.5 to 7 minutes per
 * browser, about a minute of setup comes before it (Edge's install may add up to 3) and the report step a second
 * after it. A run still going at the limit is a hang: Playwright ends it as a failure naming the interrupted tests,
 * and the report step keeps the report, before CI's job limit would cancel the job and lose both.
 */
export const E2E_RUN_LIMIT_MINUTES = 10;
export const E2E_SETUP_AND_REPORT_MINUTES = 5;
