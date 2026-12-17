---
"tencil": minor
"@tencildev/protocol": minor
"@tencildev/bridge": minor
"@tencildev/testing": minor
---

The T3 Code machine picker has Auto balance, the same as T3 Code's own: when it's on in T3 Code, a new pin starts on the machine T3 Code would pick, weighted by the machine weights set there. Machines where an agent is already working in the same repository are left out, so two comments no longer have agents editing the same files (agents in a worktree of their own don't count). A pin that runs on another machine shows that machine's name in its header and in the pin list.
