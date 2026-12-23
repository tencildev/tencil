---
'tencil': patch
---

On Windows, `tencil start` and `tencil stop` no longer hang when the Task Scheduler doesn't answer. They look up the login service there, and now go on without it after 5 seconds.
