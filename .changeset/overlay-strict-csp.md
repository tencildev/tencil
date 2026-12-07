---
'tencil': patch
---

The overlay keeps its styles on a page whose Content-Security-Policy refuses inline styles (such as `style-src 'self'`) and passes no nonce. Before, the overlay was on the page without any style there.
