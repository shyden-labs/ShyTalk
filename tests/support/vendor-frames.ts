/**
 * The vendors' own frames that axe leaves out (shyden-labs/ShyTalk#712). Google's script draws Sign in with Google in a
 * frame of Google's, whose markup the site cannot change; axe's documented way to skip content a developer has no
 * control over is to exclude it (github.com/dequelabs/axe-core/blob/develop/doc/context.md, whose own example is a
 * video site's iframe). Since axe-core 4.14 its label-in-name rule runs by default and flags Google's button inside
 * that frame (CI run 52446710168). Everything of the site's own, our container included, is still checked.
 */
export const VENDOR_FRAMES = ['#google-sign-in iframe'] as const;
