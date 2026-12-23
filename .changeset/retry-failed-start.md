---
'tencil': minor
'@tencildev/protocol': minor
'@tencildev/bridge': minor
---

A pin whose agent never started now has a "Try again" button. It sends the same comment, element and images again, to the agent, model and machine you have picked now, so you no longer have to delete the pin and write the comment again. The images are kept in memory, so they're gone after Tencil restarts. A host of the bridge turns it on with `retry`; it adds the `thread.retry` message and `retry` in `ready`.
