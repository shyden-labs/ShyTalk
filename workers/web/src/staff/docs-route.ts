/** Stub until its tests have run red (shyden-labs/ShyTalk#100 AC3). */
import type { AppSession } from '../app/session.ts';
import type { StaffEnv } from './permissions.ts';

export interface StaffDocsDeps {
  sessionOf: ((request: Request) => Promise<AppSession | null>) | null;
  staff: StaffEnv;
  assets: { fetch(request: Request): Promise<Response> };
}

export const isStaffDocs: (pathname: string) => boolean = () => false;

export const handleStaffDocs: (request: Request, deps: StaffDocsDeps) => Promise<Response> = () =>
  Promise.resolve(new Response(null, { status: 500 }));
