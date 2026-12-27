# Store listing copy

The App Store and Google Play text for ShyTalk, one file per language (`en`, `id`, `th`, `vi`, `zh`), refs shyden-labs/ShyTalk#550.

| Field | App Store Connect | Google Play Console | Limit |
| --- | --- | --- | --- |
| `name` | Name | App name | 30 characters, always `ShyTalk` |
| `subtitle` | Subtitle | (none) | 30 characters |
| `promotionalText` | Promotional Text | (none) | 170 characters |
| `shortDescription` | (none) | Short description | 80 characters |
| `description` | Description | Full description | 4,000 characters |
| `keywords` | Keywords | (none) | 100 bytes, comma-separated, no spaces by a comma |
| `releaseNotes` | What's New in This Version | Release notes | 500 characters (Play's limit; Apple allows 4,000) |

`tests/unit/store-listing.test.ts` checks every limit in every language. Every changed line in `id`, `th`, `vi` or `zh` is read back with `I18N_DIR=$PWD/store/listing node scripts/i18n/google-read-back.ts <locale>` before it is committed, and the table replaces the one in `read-back/`.
