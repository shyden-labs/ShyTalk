// Compile-only stub, so the new tests run red by name on CI before the code exists (plan 6.1 Task 3).
export const PLATFORMS: readonly string[] = [];
export type Version = readonly [number, number, number];
export interface FloorStore {
  floor(platform: 'android' | 'ios'): Promise<string | null>;
}
export interface FloorDatabase {
  prepare(sql: string): { bind(...values: unknown[]): { all(): Promise<{ results: { min_version: string }[] }> } };
}
export const parseVersion: (text: string) => Version | null = () => null;
export const compareVersions: (a: Version, b: Version) => -1 | 0 | 1 = () => 0;
export const d1FloorStore: (db: FloorDatabase) => FloorStore = () => ({ floor: () => Promise.resolve(null) });
export const checkFloor: (request: Request, store: FloorStore) => Promise<Response | null> = () => Promise.resolve(null);
