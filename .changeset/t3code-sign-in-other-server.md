---
'tencil': patch
---

On a machine where more than one person runs T3 Code, Tencil no longer tries to sign in to someone else's T3 Code with a pairing code made in your own. That failed with "That pairing code is unknown, expired, or already used" and left an unused code behind. Tencil now checks that the T3 Code it talks to is yours before it makes a code, and the error says so when it isn't: point Tencil at your own T3 Code, or paste a pairing link from the other one.
