/**
 * The proof of the terms a member accepted (shyden-labs/ShyTalk#142; UU 27/2022 Art. 24): the legal pages' version, the
 * language they were shown in and when, kept with the member whichever way they joined (an emailed code, Google or
 * Apple), with its audit row.
 */
import { audit, type AuditEnv } from '../audit.ts';
import type { TermsAccepted } from './setup-identity.ts';

const ACCEPT_TERMS_SQL = 'INSERT INTO terms_acceptance (user_id, version, locale, accepted_at) VALUES (?, ?, ?, ?)';

/** The acceptance row and its `terms.accept` audit row, to write in the batch that makes the member or right after. */
export function termsStatements(env: AuditEnv, userId: string, terms: TermsAccepted): unknown[] {
  const actor = `user:${userId}`;
  return [
    env.DB.prepare(ACCEPT_TERMS_SQL).bind(userId, terms.version, terms.locale, terms.at),
    audit(env, { actor, action: 'terms.accept', subject: actor, detail: { version: terms.version, locale: terms.locale } }),
  ];
}
