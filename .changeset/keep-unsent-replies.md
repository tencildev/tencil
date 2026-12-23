---
'tencil': patch
'@tencildev/bridge': patch
'@tencildev/protocol': minor
'@tencildev/testing': minor
---

A reply the agent doesn't take no longer leaves its pin on "Working…". The pin says the reply wasn't sent and why, and the words and images go along with your next reply (an image the agent can't take is left out then, and the pin says so). When the agent was already working on the pin, it carries on. For a host of the bridge: a note after such a message has an id that starts with `UNSENT_NOTE`, and `isUnsent` tells which messages it's about. The fakes for tests can refuse a message: `failSend` on `FakeAgentProvider`, `refuse` on `FakeT3Server`.
