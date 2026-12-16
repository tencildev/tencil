---
"tencil": minor
"@tencildev/protocol": minor
"@tencildev/bridge": minor
"@tencildev/testing": minor
---

The T3 Code machine picker has an Auto choice, so two comments no longer have agents editing the same files. Auto starts a pin on this machine unless an agent is already working in its checkout (agents in a worktree of their own don't count). Then it starts it on the linked machine with the fewest agents working in the same repository, the calmest one first. A pin that runs on another machine shows that machine's name in its header and in the pin list.
