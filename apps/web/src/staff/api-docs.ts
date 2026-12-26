/** Stub until its tests have run red (shyden-labs/ShyTalk#100 AC3). */
export const SUBMIT_METHODS = [] as const;
type Environment = 'dev' | 'test' | 'prod';
interface Server {
  url: string;
  description?: string;
}
export const environmentOf: (status: number, body: unknown) => Environment | null = () => 'dev';
export const forThisSite: <S extends { servers?: Server[] }>(
  spec: S,
  origin: string,
  environment: Environment | null,
) => { spec: S; supportedSubmitMethods: string[] } = (spec) => ({ spec, supportedSubmitMethods: ['get'] });
