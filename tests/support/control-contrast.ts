/**
 * Form fields show their edge at 3:1 or more against what surrounds them (WCAG 2.2 success criterion 1.4.11,
 * Non-text Contrast; shyden-labs/ShyTalk#557 AC1). axe judges text at 4.5:1 but not a field's edge, so the end-to-end
 * look check reads each field's colours inside the page with `FIELD_COLOURS` and `fieldFindings` judges them.
 *
 * Buttons are left out: their text names them, and axe holds that text to 4.5:1. Checkboxes and radio buttons are
 * left out too: the browser draws them itself, so their computed colours do not describe what is shown.
 */

/** One form field's colours, as the page computes them. */
export interface FieldSample {
  /** The field, as `tag#id`, `tag[name=...]` or the tag alone. */
  name: string;
  /** Whether the page shows it (a box with width and height, not `visibility: hidden`); a hidden field is not judged. */
  shown: boolean;
  /** Its computed background colour. */
  fill: string;
  /** The colour of its widest border side. */
  border: string;
  /** That side's width in CSS pixels. */
  borderWidth: number;
  /** The background colour of its nearest ancestor that has one: what the field sits on. */
  surround: string;
}

/** The contrast an edge needs (WCAG 2.2, 1.4.11). */
const NON_TEXT_MINIMUM = 3;

/** The input types that are not typed in or picked from, or that the browser draws itself (see above). */
const NOT_FIELDS = ['hidden', 'checkbox', 'radio', 'submit', 'button', 'reset', 'image'];

/** Every field a member types in or picks from, shown or not: what `FIELD_COLOURS` samples, and what a count matches. */
export const FIELD_SELECTOR = [`input${NOT_FIELDS.map((type) => `:not([type="${type}" i])`).join('')}`, 'select', 'textarea'].join(', ');

/** Run inside the page; returns a `FieldSample` for every element `FIELD_SELECTOR` matches, in page order. */
export const FIELD_COLOURS = `() => {
  const clear = (colour) => colour === 'transparent' || /,\\s*0\\)$|\\/\\s*0\\)$/.test(colour);
  const surround = (element) => {
    for (let at = element.parentElement; at; at = at.parentElement) {
      const colour = getComputedStyle(at).backgroundColor;
      if (!clear(colour)) return colour;
    }
    return 'rgb(255, 255, 255)';
  };
  const name = (element) => {
    const tag = element.tagName.toLowerCase();
    if (element.id) return tag + '#' + element.id;
    const field = element.getAttribute('name');
    return field ? tag + '[name=' + field + ']' : tag;
  };
  return [...document.querySelectorAll(${JSON.stringify(FIELD_SELECTOR)})].map((element) => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    const sides = ['Top', 'Right', 'Bottom', 'Left']
      .map((side) => ({ width: Number.parseFloat(style['border' + side + 'Width']) || 0, colour: style['border' + side + 'Color'] }))
      .sort((a, b) => b.width - a.width);
    return {
      name: name(element),
      shown: box.width > 0 && box.height > 0 && style.visibility !== 'hidden',
      fill: style.backgroundColor,
      border: sides[0].colour,
      borderWidth: sides[0].width,
      surround: surround(element),
    };
  });
}`;

type Rgba = readonly [number, number, number, number];

/** A computed `rgb()` or `rgba()` colour, in either the comma or the space form. */
function parse(colour: string, field: string): Rgba {
  const parts = /^rgba?\(([^)]*)\)$/
    .exec(colour.trim())?.[1]
    ?.split(/[\s,/]+/)
    .filter(Boolean)
    .map(Number);
  if (parts === undefined || parts.length < 3 || parts.length > 4 || parts.some((part) => Number.isNaN(part))) {
    throw new Error(`${field}: unreadable colour "${colour}"`);
  }
  const [r = 0, g = 0, b = 0, a = 1] = parts;
  return [r, g, b, a];
}

/** `top` laid over the opaque `under`, as the browser paints it. */
function over(top: Rgba, under: Rgba): Rgba {
  const [r, g, b, a] = top;
  return [r * a + under[0] * (1 - a), g * a + under[1] * (1 - a), b * a + under[2] * (1 - a), 1];
}

/** Relative luminance (WCAG 2.2, its definitions). */
function luminance([r, g, b]: Rgba): number {
  const [lr, lg, lb] = [r, g, b].map((channel) => {
    const c = channel / 255;
    return c <= 0.039_28 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function ratio(a: Rgba, b: Rgba): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** The best contrast the field's edge shows against its surround: its fill's, or its border's when it has one. */
function edgeRatio(sample: FieldSample): number {
  const surround = over(parse(sample.surround, sample.name), [255, 255, 255, 1]);
  const fill = over(parse(sample.fill, sample.name), surround);
  const border = over(parse(sample.border, sample.name), fill);
  const byFill = ratio(fill, surround);
  return sample.borderWidth > 0 ? Math.max(byFill, ratio(border, surround)) : byFill;
}

/** Every shown field whose edge is under 3:1, in page order, each with its ratio. */
/**
 * What is wrong with a page's fields: first a probe that sampled other than the `held` fields the page holds (counted
 * apart, by `FIELD_SELECTOR`), so a probe that saw nothing never passes; then every weak field.
 */
export function fieldFindings(samples: readonly FieldSample[], held: number): string[] {
  const missed = samples.length === held ? [] : [`sampled ${String(samples.length)} of the ${String(held)} fields the page holds`];
  return [...missed, ...weakFields(samples)];
}

export function weakFields(samples: readonly FieldSample[]): string[] {
  return samples.flatMap((sample) => {
    if (!sample.shown) return [];
    const measured = edgeRatio(sample);
    return measured < NON_TEXT_MINIMUM ? [`${sample.name}: ${measured.toFixed(2)}:1, under 3:1`] : [];
  });
}
