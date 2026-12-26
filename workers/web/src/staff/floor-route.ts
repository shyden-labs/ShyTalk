// Compile-only stub, so the new tests run red by name before the code exists (plan 6.1 Task 4).
import type { AppSession } from '../app/session.ts';
import type { AuditEnv } from '../audit.ts';

export interface FloorChange {
  platform: 'android' | 'ios';
  from: string | null;
  to: string;
  force: boolean;
  by: string;
  at: number;
}
export interface StaffFloorStore {
  read(): Promise<{ android: string | null; ios: string | null }>;
  set(change: FloorChange): Promise<void>;
}
export interface StaffDeps {
  sessionOf: (request: Request) => Promise<AppSession | null>;
  staff: { STAFF_ADMINS?: string };
  floors: StaffFloorStore;
  now: () => number;
}
export interface StaffFloorDatabase {
  prepare(sql: string): {
    bind(...values: unknown[]): unknown;
    all(): Promise<{ results: { platform: string; min_version: string }[] }>;
  };
  batch(statements: unknown[]): Promise<unknown>;
}
export const handleStaffApi: (request: Request, deps: StaffDeps) => Promise<Response> = () =>
  Promise.resolve(new Response(null, { status: 501 }));
export const d1StaffFloorStore: (env: AuditEnv & { DB: StaffFloorDatabase }) => StaffFloorStore = () => ({
  read: () => Promise.resolve({ android: null, ios: null }),
  set: () => Promise.resolve(),
});
