---
'tencil': patch
---

The Update button in the overlay's settings shows up soon after a release. The daemon now looks for a new Tencil about once an hour instead of once a day, and also when a page connects (at most once every ten minutes). Before, a daemon that started just before a release only saw it a day later.
