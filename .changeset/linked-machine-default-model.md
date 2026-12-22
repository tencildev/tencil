---
'tencil': minor
'@tencildev/testing': minor
---

With another T3 Code machine picked, the composer now names the model that will run instead of "Default model": the project's own default on that machine, else this machine's default if it has that model, else the first model it lists. T3 Code does not share a default set for that whole machine, so that one is no longer used: set it on the project there, or pick a model. A thread no longer fails to start there when that machine has no default model.
