/**
 * The after-deploy smoke's DEV pass (issue shyden-labs/repo-template#243):
 *
 *   SMOKE_ADDRESS=https://dev.example.com SMOKE_DEV_DOOR=true node scripts/smoke-pass.ts
 *
 * Behind a DEV door (SMOKE_DEV_DOOR=true, from smoke.yml's `dev-door` input) it swaps the environment's Access service token for a 1-hour
 * machine pass for that host alone, from the sign-in's `/machine` (docs/dev-pass.md,
 * "Adopting it", step 4). It masks the pass, then hands it on as this step's output, which
 * smoke.yml gives the checks step alone as `DEV_PASS`; it never prints it. It imports nothing installed, so the long-lived
 * service token never shares a step with a dependency's code (the shyden-labs/repo-template#193
 * rule); scripts/smoke.ts then runs the checks holding only the pass.
 */
import { appendFileSync } from 'node:fs';
import { runIfEntry } from './cli.ts';

export interface PassDeps {
  fetch: typeof fetch;
  log: (line: string) => void;
  appendFile: (file: string, text: string) => void;
}

/** How each smoke failure reads in the GitHub Actions log. */
export const failure = (text: string) => `::error title=Smoke check failed::${text}`;

/** The address the deploy just deployed, or why it is refused. */
export function addressOf(text: string | undefined): URL | string {
  if (text === undefined || text === '') {
    return 'SMOKE_ADDRESS is not set: the deploy step writes address=<the https address it deployed> to $GITHUB_OUTPUT';
  }
  const refused = `SMOKE_ADDRESS must be an https address (or http on 127.0.0.1), not "${text}"`;
  if (!URL.canParse(text)) return refused;
  const address = new URL(text);
  const allowed = address.protocol === 'https:' || (address.protocol === 'http:' && address.hostname === '127.0.0.1');
  return allowed ? address : refused;
}

/**
 * Whether the deploy says its address sits behind a DEV door, which lets nothing through without
 * a pass. The deploy says so (smoke.yml's `dev-door` input, as SMOKE_DEV_DOOR); the host name is
 * never read for it, since a door can be any host (shyden-labs/repo-template#247).
 */
export const behindDevDoor = (env: Record<string, string | undefined>) => env.SMOKE_DEV_DOOR === 'true';

/** A machine pass for the host. The request follows no redirect, so the token goes to the sign-in alone. */
export async function mintPass(
  fetchFn: typeof fetch,
  signin: string,
  host: string,
  clientId: string,
  clientSecret: string,
): Promise<string> {
  const answer = await fetchFn(`${signin}/machine?for=${host}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'CF-Access-Client-Id': clientId, 'CF-Access-Client-Secret': clientSecret },
  });
  if (answer.status !== 200) throw new Error(`the sign-in refused a machine pass for ${host}: ${answer.status}`);
  const { pass } = (await answer.json()) as { pass?: unknown };
  if (typeof pass !== 'string' || pass === '') throw new Error(`the sign-in answered with no machine pass for ${host}`);
  return pass;
}

/** The real network, output and $GITHUB_OUTPUT file. */
export const LIVE: PassDeps = {
  fetch: globalThis.fetch,
  log: (line) => {
    console.log(line);
  },
  appendFile: appendFileSync,
};

const SETTINGS = ['DEV_PASS_SIGNIN', 'DEV_PASS_CLIENT_ID', 'DEV_PASS_CLIENT_SECRET', 'GITHUB_OUTPUT'] as const;

export async function main(_args: string[], env: Record<string, string | undefined> = process.env, deps: PassDeps = LIVE): Promise<number> {
  const address = addressOf(env.SMOKE_ADDRESS);
  if (typeof address === 'string') {
    deps.log(failure(address));
    return 1;
  }
  if (!behindDevDoor(env)) {
    deps.log(`The deploy says ${address.host} is not behind a DEV door, so the smoke needs no pass.`);
    return 0;
  }
  const missing = SETTINGS.filter((name) => (env[name] ?? '') === '');
  if (missing.length > 0) {
    deps.log(
      failure(`${address.host} is a DEV door, so the smoke needs ${missing.join(', ')} to mint its machine pass (docs/dev-pass.md)`),
    );
    return 1;
  }
  const { DEV_PASS_SIGNIN, DEV_PASS_CLIENT_ID, DEV_PASS_CLIENT_SECRET, GITHUB_OUTPUT } = env as Record<(typeof SETTINGS)[number], string>;
  let pass: string;
  try {
    pass = await mintPass(deps.fetch, DEV_PASS_SIGNIN, address.host, DEV_PASS_CLIENT_ID, DEV_PASS_CLIENT_SECRET);
  } catch (error) {
    deps.log(failure((error as Error).message));
    return 1;
  }
  // Masked before anything else, so the runner hides it in every later line of the log.
  deps.log(`::add-mask::${pass}`);
  // A step output, which smoke.yml maps into the checks step alone, so no install step ever holds it.
  deps.appendFile(GITHUB_OUTPUT, `pass=${pass}\n`);
  deps.log(`Minted a machine pass for ${address.host}.`);
  return 0;
}

await runIfEntry(import.meta.url, main);
