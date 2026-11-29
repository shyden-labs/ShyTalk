/**
 * A machine's DEV pass (issue #314, AC3). CI and the phone runs on this Mac hold the Cloudflare
 * Access service token `shytalk CI dev`; the DEV sign-in swaps it for a 1-hour pass at
 * `POST /machine?for=<host>` and answers 200 with `{"pass": "<pass>"}`
 * (shyden-labs/repo-template docs/dev-pass.md, step 4). The pass then goes to the door as the
 * `X-Dev-Pass` header or the `__Host-devpass` cookie.
 *
 *   node scripts/dev-pass/machine-pass.ts <host>
 *
 * prints only the pass, with no newline, for the caller to mask; the token comes from
 * DEV_ACCESS_CLIENT_ID and DEV_ACCESS_CLIENT_SECRET. Any answer but a 200 carrying a pass fails
 * naming the status and the sign-in's `x-dev-pass-refused` check. The token travels only in the
 * two Access headers: it is never logged and never put in an error.
 */
import { runIfEntry } from '../cli.ts';

export const SIGNIN_ORIGIN = 'https://dev-signin.shyden.co.uk';

export async function machinePass(host: string, id: string, secret: string, fetcher: typeof fetch = fetch): Promise<string> {
  if (id === '') throw new Error('machinePass: the service token id is empty');
  if (secret === '') throw new Error('machinePass: the service token secret is empty');
  const answer = await fetcher(`${SIGNIN_ORIGIN}/machine?${new URLSearchParams({ for: host }).toString()}`, {
    method: 'POST',
    headers: { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret },
    redirect: 'manual',
  });
  if (answer.status !== 200) {
    const check = answer.headers.get('x-dev-pass-refused') ?? 'no x-dev-pass-refused header';
    throw new Error(`machinePass: the sign-in answered ${String(answer.status)} for ${host} (${check})`);
  }
  const body = (await answer.json()) as { pass?: unknown } | null;
  const pass = body?.pass;
  if (typeof pass !== 'string' || pass === '') throw new Error(`machinePass: the sign-in answered 200 for ${host} with no pass`);
  return pass;
}

export async function main(
  args: string[],
  env: Record<string, string | undefined> = process.env,
  write: (text: string) => void = (text) => {
    process.stdout.write(text);
  },
  fetcher: typeof fetch = fetch,
): Promise<number> {
  const host = args[0] ?? '';
  if (host === '') throw new Error('usage: node scripts/dev-pass/machine-pass.ts <host>');
  const id = env['DEV_ACCESS_CLIENT_ID'] ?? '';
  if (id === '') throw new Error('machinePass: DEV_ACCESS_CLIENT_ID is unset');
  const secret = env['DEV_ACCESS_CLIENT_SECRET'] ?? '';
  if (secret === '') throw new Error('machinePass: DEV_ACCESS_CLIENT_SECRET is unset');
  write(await machinePass(host, id, secret, fetcher));
  return 0;
}

await runIfEntry(import.meta.url, main);
