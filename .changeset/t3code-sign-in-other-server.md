---
'tencil': patch
---

On a machine where more than one person runs T3 Code, Tencil no longer tries to sign in to someone else's T3 Code with a pairing code made in your own. That failed with "That pairing code is unknown, expired, or already used" and left an unused code behind. Tencil now checks that the T3 Code it talks to is yours before it makes a code. When it isn't, reaching other machines says why; point Tencil at your own T3 Code (`--t3-url` or `TENCIL_T3_URL`, or leave both unset to use the one you run).
