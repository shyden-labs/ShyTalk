/**
 * The privacy-policy lines that say what an account keeps (#171): each is
 * checked on the real English and Indonesian privacy pages, on every device.
 */
export const ACCOUNT_PRIVACY_KEYS = [
  'accountH',
  'account',
  'account1',
  'account2',
  'account3',
  'account4',
  'account5',
  'account6',
  'account7',
  'account8',
  'account9',
  'accountWhy',
  'briefH',
  'brief1',
  'brief2',
  'brief3',
  'brief4',
  'brief5',
  'brief6',
  'briefAfter',
  'keptAccount',
  'othersSignIn',
  'staffAccount',
] as const;

/**
 * The privacy-policy lines that say what a support request keeps, for how long, and what stays after its text goes
 * (shyden-labs/ShyTalk#717, for shyden-labs/shydesk#191 AC3): their own section, just before Contact.
 */
export const SUPPORT_PRIVACY_KEYS = [
  'supportH',
  'support',
  'support1',
  'support2',
  'support3',
  'supportKept',
  'supportAfter',
  'supportSpam',
] as const;
