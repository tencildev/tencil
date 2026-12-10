---
'tencil': minor
---

The Tencil browser extension works without a daemon: on a page where none runs, it loads its bundled overlay and reaches Tencil Cloud. You sign in with GitHub in a popup under the extension's toolbar button, say once which repository and branch the site is built from, confirm the link, and changes are made using pull requests. On such a site a click on the toolbar button opens that popup, with the link, your account and "Turn off Tencil for this site". The sign-in in that popup also offers "Use this computer instead": it says how to start Tencil on your computer, and moves the page there once it runs. The token stays in the extension and the popup is out of the page's reach, so a site never learns your repositories and can't click for you. Tencil Cloud works on `https` pages and on sites on your computer. A linked site that isn't on your computer loads Tencil again by itself once you allow the extension on it in Chrome. With a daemon running, the extension does what it did before.

The extension asks for more than the published one: `identity` (the sign-in window), access to `https://cloud.tencil.dev`, and, only when you allow a linked site in Chrome, access to that `https` site. Access to cloud.tencil.dev is new for people who have the extension, so Chrome turns it off after this update until they accept.
