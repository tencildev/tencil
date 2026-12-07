---
'tencil': minor
---

The Tencil browser extension works without a daemon: on a page where none runs, it loads its bundled overlay and reaches Tencil Cloud. You sign in with GitHub in a panel the extension draws, say once which repository and branch the site is built from, and changes arrive as pull requests. The token stays in the extension and the picker is out of the page's reach, so a site never learns your repositories. A linked site that isn't on your computer loads Tencil again by itself once you allow the extension on it in Chrome. With a daemon running, the extension does what it did before.
