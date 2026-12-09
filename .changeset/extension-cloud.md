---
'tencil': minor
---

The Tencil browser extension works without a daemon: on a page where none runs, it loads its bundled overlay and reaches Tencil Cloud. You sign in with GitHub in a small window of the extension's own, say once which repository and branch the site is built from, confirm the link, and changes are made using pull requests. The token stays in the extension and the window is out of the page's reach, so a site never learns your repositories and can't click for you. Tencil Cloud works on `https` pages and on sites on your computer. A linked site that isn't on your computer loads Tencil again by itself once you allow the extension on it in Chrome. With a daemon running, the extension does what it did before.

The extension asks for more than the published one: `identity` (the sign-in window), access to `https://cloud.tencil.dev`, and, only when you allow a linked site in Chrome, access to that `https` site. Access to cloud.tencil.dev is new for people who have the extension, so Chrome turns it off after this update until they accept.
