---
'tencil': minor
---

The overlay can reach Tencil Cloud through the Tencil browser extension, on a page that was not built for Tencil Cloud and has no daemon. The extension holds the connection and the sign-in, so the page never sees the token: the overlay passes its messages to the extension instead of opening a socket. While the extension needs you (to sign in, or to say which repository and branch the site is built from), the toolbar says so and opens the extension's setup window. Settings shows what the site is linked to, with Change, and Sign out opens that window too. Through the extension, Settings has no Instructions page: a site can't leave instructions for later runs. The comment box has no machine picker there either: Tencil Cloud runs on machines of its own. Pages with a daemon or a Tencil Cloud build work as before.
