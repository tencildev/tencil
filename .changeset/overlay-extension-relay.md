---
'tencil': minor
---

The overlay can reach Tencil Cloud through the Tencil browser extension, on a page that was not built for Tencil Cloud and has no daemon. The extension holds the connection and the sign-in, so the page never sees the token: the overlay passes its messages to the extension instead of opening a socket. While the extension's panel needs you (to sign in, or to say which repository and branch the site is built from), the toolbar says so and opens the panel. Settings shows what the site is linked to, with Change, and Sign out. Pages with a daemon or a Tencil Cloud build work as before.
