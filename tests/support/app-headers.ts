/**
 * The headers every app call carries (plan 6.1 Task 3, shyden-labs/ShyTalk#77):
 * the platform, and for the phone apps their version, which the server holds
 * to the platform's floor. The website names itself `web` and sends no version.
 */
export const PLATFORM_HEADER = 'X-ShyTalk-Platform';
export const VERSION_HEADER = 'X-ShyTalk-Version';

export function appHeaders(platform: 'web'): Record<string, string>;
export function appHeaders(platform: 'android' | 'ios', version: string): Record<string, string>;
export function appHeaders(platform: string, version?: string): Record<string, string> {
  return version === undefined ? { [PLATFORM_HEADER]: platform } : { [PLATFORM_HEADER]: platform, [VERSION_HEADER]: version };
}
