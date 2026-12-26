/** One form field's colours, as the page computes them. */
export interface FieldSample {
  name: string;
  fill: string;
  border: string;
  borderWidth: number;
  surround: string;
}

/** A stub until the judge is written: it judges nothing. */
export function weakFields(samples: readonly FieldSample[]): string[] {
  return samples.flatMap(() => []);
}
