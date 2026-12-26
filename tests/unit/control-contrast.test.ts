/**
 * Every form field shows its edge at 3:1 or more against what surrounds it (WCAG 2.2 1.4.11 Non-text Contrast;
 * shyden-labs/ShyTalk#557 AC1). axe measures text at 4.5:1 but not a field's edge, so the end-to-end look check
 * samples each field's colours in the page and `weakFields` judges them here.
 */
import { describe, expect, it } from 'vitest';
import { fieldFindings, weakFields, type FieldSample } from '../support/control-contrast.ts';

const WHITE = 'rgb(255, 255, 255)';
const NAVY = 'rgb(22, 18, 58)';

function field(overrides: Partial<FieldSample>): FieldSample {
  return {
    name: 'input#email',
    shown: true,
    fill: 'rgba(0, 0, 0, 0)',
    border: 'rgb(0, 0, 0)',
    borderWidth: 0,
    surround: WHITE,
    ...overrides,
  };
}

describe('weakFields', () => {
  it('passes a field whose 1px border reaches 3:1 against its surround', () => {
    expect(weakFields([field({ border: 'rgb(118, 118, 118)', borderWidth: 1 })])).toEqual([]);
  });

  it('names a field whose faint border and clear fill leave its edge under 3:1, with the ratio', () => {
    expect(weakFields([field({ border: 'rgb(204, 204, 204)', borderWidth: 1 })])).toEqual(['input#email: 1.61:1, under 3:1']);
  });

  it('passes a borderless field whose fill reaches 3:1 against its surround', () => {
    expect(weakFields([field({ fill: NAVY })])).toEqual([]);
  });

  it('ignores a border with no width, however dark its colour', () => {
    expect(weakFields([field({ border: 'rgb(0, 0, 0)', borderWidth: 0 })])).toEqual(['input#email: 1.00:1, under 3:1']);
  });

  it('lays a see-through fill over the surround before measuring it', () => {
    expect(weakFields([field({ fill: 'rgba(0, 0, 0, 0.5)' })])).toEqual([]);
    expect(weakFields([field({ fill: 'rgba(0, 0, 0, 0.1)' })])).toEqual(['input#email: 1.25:1, under 3:1']);
  });

  it('measures on a dark surround as on a light one', () => {
    expect(weakFields([field({ surround: NAVY, border: 'rgb(255, 255, 255)', borderWidth: 1 })])).toEqual([]);
    expect(weakFields([field({ surround: NAVY, border: 'rgb(40, 36, 80)', borderWidth: 1 })])).toEqual(['input#email: 1.23:1, under 3:1']);
  });

  it('measures on a near-black surround, whose dark channels take the linear part of the luminance formula', () => {
    const NEAR_BLACK = 'rgb(10, 10, 10)';
    expect(weakFields([field({ surround: 'rgb(0, 0, 0)', border: 'rgb(255, 255, 255)', borderWidth: 1 })])).toEqual([]);
    expect(weakFields([field({ surround: NEAR_BLACK, border: 'rgb(40, 40, 40)', borderWidth: 1 })])).toEqual([
      'input#email: 1.34:1, under 3:1',
    ]);
  });

  it('keeps the better of border and fill, and names every weak field in page order', () => {
    expect(
      weakFields([
        field({ name: 'select#language', fill: NAVY, border: 'rgb(204, 204, 204)', borderWidth: 1 }),
        field({ name: 'textarea#message' }),
        field({ name: 'input#name', border: 'rgb(204, 204, 204)', borderWidth: 2 }),
      ]),
    ).toEqual(['textarea#message: 1.00:1, under 3:1', 'input#name: 1.61:1, under 3:1']);
  });

  it('refuses a colour it cannot read, naming the field, rather than passing it', () => {
    expect(() => weakFields([field({ fill: 'color(srgb 0 0 0)' })])).toThrow('input#email: unreadable colour "color(srgb 0 0 0)"');
    expect(() => weakFields([field({ border: 'rgb(none 0 0)' })])).toThrow('input#email: unreadable colour "rgb(none 0 0)"');
    expect(() => weakFields([field({ surround: 'rgb(1, 2, 3, 0.5, 9)' })])).toThrow(
      'input#email: unreadable colour "rgb(1, 2, 3, 0.5, 9)"',
    );
    expect(() => weakFields([field({ fill: 'rgb(1, 2)' })])).toThrow('input#email: unreadable colour "rgb(1, 2)"');
  });

  it('finds nothing weak on a page with no fields', () => {
    expect(weakFields([])).toEqual([]);
  });

  it('leaves out a field the page does not show', () => {
    expect(weakFields([field({ shown: false })])).toEqual([]);
  });
});

describe('fieldFindings', () => {
  it('finds nothing when every field the page holds was sampled and each edge reaches 3:1', () => {
    expect(fieldFindings([field({ fill: NAVY }), field({ name: 'input#name', shown: false })], 2)).toEqual([]);
  });

  it('names a probe that sampled fewer fields than the page holds, so a silent probe never passes', () => {
    expect(fieldFindings([], 2)).toEqual(['sampled 0 of the 2 fields the page holds']);
    expect(fieldFindings([field({ fill: NAVY }), field({ fill: NAVY })], 1)).toEqual(['sampled 2 of the 1 fields the page holds']);
  });

  it('names a count that differs and every weak field together', () => {
    expect(fieldFindings([field({})], 3)).toEqual(['sampled 1 of the 3 fields the page holds', 'input#email: 1.00:1, under 3:1']);
  });
});
