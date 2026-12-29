/**
 * What the vendors draw on the site's pages, which axe leaves out (shyden-labs/ShyTalk#712). Google's script draws Sign in
 * with Google inside the site's `#google-sign-in` container: in a frame of Google's where it can, and straight into the
 * page where it cannot (a browser with no Google session, as on CI: run 52449521287 named `.nsm7Bb-HzV7m-LgbsSe` with no
 * frame before it). The site cannot change that markup; axe's documented way to skip content a developer has no control
 * over is to exclude it (github.com/dequelabs/axe-core/blob/develop/doc/context.md, whose own example is a video site's
 * iframe). Excluding an element leaves out its frames too. The container itself, and everything else of the site's, is
 * still checked.
 */
export const VENDOR_CONTENT = ['#google-sign-in > *'] as const;
