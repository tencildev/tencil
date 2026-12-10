---
'@tencildev/protocol': minor
'@tencildev/bridge': patch
---

Add the messages Tencil Cloud uses on a page without a build, where the
browser extension loads the overlay: `branch.select` from the client,
`branch.choices` and `site.linked` from the host. `project.unknown` can carry
`install`, `reason` and `previous`, `project.choices` can carry `install`, and
`error` can carry a `code` (`SiteErrorCode`). All of it is optional, so the
protocol version stays 1. The bridge refuses `branch.select`, like
`project.choices`; a host that links sites handles it first.
