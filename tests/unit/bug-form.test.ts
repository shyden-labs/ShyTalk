import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * A bug is reported by answering set questions, never in one free-text box
 * (shyden-labs/repo-template#447, Refs #766; Shyden, 2026-12-13: "otherwise we will miss
 * information we need to debug"). The format is GitHub's issue form syntax.
 */

interface Question {
  type: string;
  id?: string;
  attributes: { value?: string; label?: string; options?: string[]; render?: string };
  validations?: { required?: boolean };
}

const FORM = '.github/ISSUE_TEMPLATE/bug.yml';
const source = () => readFileSync(FORM, 'utf8');
const body = () => (parse(source()) as { body: Question[] }).body;

function question(id: string): Question {
  const found = body().find((q) => q.id === id);
  if (found === undefined) throw new Error(`no question with id ${id}`);
  return found;
}

const REQUIRED = ['where', 'what-happened', 'expected', 'steps', 'how-often', 'machine'];
const OPTIONAL = ['output', 'system-version', 'version', 'pictures'];

describe('the bug report form', () => {
  it('asks every question once, in this order', () => {
    expect(body().flatMap((q) => q.id ?? [])).toEqual([
      'where',
      'what-happened',
      'expected',
      'steps',
      'output',
      'how-often',
      'machine',
      'system-version',
      'version',
      'pictures',
    ]);
  });

  it.each(REQUIRED)('requires %s', (id) => {
    expect(question(id).validations?.required).toBe(true);
  });

  it.each(OPTIONAL)('leaves %s optional', (id) => {
    expect(question(id).validations?.required ?? false).toBe(false);
  });

  it.each(['where', 'how-often', 'machine'])('offers a list for %s', (id) => {
    expect(question(id).type).toBe('dropdown');
    expect(question(id).attributes.options?.length).toBeGreaterThan(1);
  });

  // GitHub selects a required list's first option by itself, so a skipped question would file a false answer.
  it.each(['where', 'how-often', 'machine'])('starts the list for %s at "Not sure"', (id) => {
    expect(question(id).attributes.options?.[0]).toBe('Not sure');
  });

  it('lets a reporter name a part the list does not hold', () => {
    expect(question('where').attributes.options).toContain('Something else');
  });

  it('keeps a message exactly as it was printed', () => {
    expect(question('output').attributes.render).toBe('shell');
  });

  it('warns against pasting secrets or personal details before the first question', () => {
    expect(body()[0]?.type).toBe('markdown');
    expect(body()[0]?.attributes.value).toContain('Leave out passwords, keys, tokens and personal details: a report is public.');
  });

  it("lists ShyTalk's own parts under where it went wrong", () => {
    expect(question('where').attributes.options).toEqual([
      'Not sure',
      'The website',
      'Signing up or signing in',
      'The Android app',
      'The iPhone or iPad app',
      'The roadmap',
      'Something else',
    ]);
  });

  it('lists the devices ShyTalk runs on under where it was running', () => {
    expect(question('machine').attributes.options).toEqual([
      'Not sure',
      'An Android phone or tablet',
      'An iPhone or iPad',
      'A web browser on a computer',
      'A web browser on a phone or tablet',
    ]);
  });

  it('shows no email address', () => {
    expect(source()).not.toMatch(/mailto:|[\w.+-]+@[\w-]+\.\w/);
  });
});

describe('the new issue page', () => {
  it('offers the forms only, never an empty box', () => {
    const config = parse(readFileSync('.github/ISSUE_TEMPLATE/config.yml', 'utf8')) as Record<string, unknown>;
    expect(config['blank_issues_enabled']).toBe(false);
  });
});
