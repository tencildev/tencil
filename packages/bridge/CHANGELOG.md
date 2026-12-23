# @tencildev/bridge

## 0.15.0

### Minor Changes

- [#117](https://github.com/tencildev/tencil/pull/117) [`aa00ea9`](https://github.com/tencildev/tencil/commit/aa00ea90f1d9ccfc4558b1665450edbecf3e2edf) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - A pin whose agent never started now has a "Try again" button. It sends the same comment, element and images again, to the agent, model and machine you have picked now, so you no longer have to delete the pin and write the comment again. The images are kept in memory, so they're gone after Tencil restarts. A host of the bridge turns it on with `retry`; it adds the `thread.retry` message and `retry` in `ready`.

- [#117](https://github.com/tencildev/tencil/pull/117) [`b4504fe`](https://github.com/tencildev/tencil/commit/b4504fe45e6fccb3b21b32bcab1f2a730c412ec2) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - The comment box and a pin's reply box can say that the agent can't start, and why, before you send your comment: a quiet line under what you write, with its addresses as links. Where pins have team comments it shows once you mention `@tencil`. For a host of the bridge: set `agentUnavailable` on a client, and change or clear it with `setAgentUnavailable`. It adds `agentUnavailable` in `ready` and the `agent.unavailable` message. Tencil on your own computer doesn't use it.

### Patch Changes

- [#117](https://github.com/tencildev/tencil/pull/117) [`a276412`](https://github.com/tencildev/tencil/commit/a276412b449293eb9bd4f346befd4187d72b8143) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - A comment for an existing thread is no longer lost when the model you picked for that thread can't be switched, for example because the agent is offline. It stays on its pin with the reason, and goes along with your next reply, on the model the thread is already on.

- [#117](https://github.com/tencildev/tencil/pull/117) [`9f92645`](https://github.com/tencildev/tencil/commit/9f92645adb6d16d06efbdd56534c6334223b35a4) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - A reply the agent doesn't take no longer leaves its pin on "Working…". The pin says the reply wasn't sent and why, and the words and images go along with your next reply (an image the agent can't take is left out then, and the pin says so). When the agent was already working on the pin, it carries on. For a host of the bridge: a note after such a message has an id that starts with `UNSENT_NOTE`, and `isUnsent` tells which messages it's about. The fakes for tests can refuse a message: `failSend` on `FakeAgentProvider`, `refuse` on `FakeT3Server`.

- [#118](https://github.com/tencildev/tencil/pull/118) [`377e333`](https://github.com/tencildev/tencil/commit/377e33313f2cbaaa088580255aa21bfd3fbb5f2f) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - A model you picked now also runs on another T3 Code machine that has it but leaves it off its short list, and the composer shows it there. Before, that machine's default ran instead.

- [#117](https://github.com/tencildev/tencil/pull/117) [`4c79b38`](https://github.com/tencildev/tencil/commit/4c79b38fd2ab526fa8c5b6a8d6db2e47ccfdec0f) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - When the agent can't start on a pin, the reason is easier to read and act on: addresses in it are links, and the steps of a turn that failed no longer get a green check. Asking again on a pin that didn't start sends its screenshots along, where pins have comments.
- Updated dependencies [[`9f92645`](https://github.com/tencildev/tencil/commit/9f92645adb6d16d06efbdd56534c6334223b35a4), [`377e333`](https://github.com/tencildev/tencil/commit/377e33313f2cbaaa088580255aa21bfd3fbb5f2f), [`aa00ea9`](https://github.com/tencildev/tencil/commit/aa00ea90f1d9ccfc4558b1665450edbecf3e2edf), [`b4504fe`](https://github.com/tencildev/tencil/commit/b4504fe45e6fccb3b21b32bcab1f2a730c412ec2)]:
  - @tencildev/protocol@0.18.0

## 0.14.0

### Minor Changes

- [#103](https://github.com/tencildev/tencil/pull/103) [`f89a8c5`](https://github.com/tencildev/tencil/commit/f89a8c5a0351bb2f90c4f521d8f1ce524a099a1b) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - When a T3 Code machine doesn't have the project yet, the pin now offers to clone it there. It suggests a folder next to that machine's other repositories, which you can change. Once the clone is done, T3 Code has the project and the agent starts on your comment (or on the whole batch).

### Patch Changes

- Updated dependencies [[`f89a8c5`](https://github.com/tencildev/tencil/commit/f89a8c5a0351bb2f90c4f521d8f1ce524a099a1b)]:
  - @tencildev/protocol@0.17.0

## 0.13.0

### Minor Changes

- [#49](https://github.com/tencildev/tencil/pull/49) [`c7b3ce0`](https://github.com/tencildev/tencil/commit/c7b3ce009db8ffef5169647f142eb6662d318d95) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Comment on an area instead of one element: in comment mode, drag a box over the page. The agent gets a screenshot of the box, the elements it touches as a tree (with their components, sizes, and how much of each is inside the box), and the space between neighbouring elements with the gap or margins that make it.

- [#92](https://github.com/tencildev/tencil/pull/92) [`052d281`](https://github.com/tencildev/tencil/commit/052d28150501e5253de138aef854828ce251d92d) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Pick a model for a T3 Code thread on another machine: the composer lists that machine's models instead of saying it runs its default. It no longer offers screenshots or pasted images for a comment or reply that goes to another machine, since T3 Code can't send them there yet. When that machine can't say which models it has as the thread starts, the thread doesn't start, rather than run a model other than the one picked.

- [#90](https://github.com/tencildev/tencil/pull/90) [`f256cda`](https://github.com/tencildev/tencil/commit/f256cda0dc759aced90ed00d67eddd525c421771) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - The T3 Code machine picker has Auto balance, the same as T3 Code's own: when it's on in T3 Code, a new pin starts on the machine T3 Code would pick, weighted by the machine weights set there. Machines where an agent is already working in the same repository are left out, so two comments no longer have agents editing the same files (agents in a worktree of their own don't count). A pin that runs on another machine shows that machine's name in its header and in the pin list.

### Patch Changes

- Updated dependencies [[`c7b3ce0`](https://github.com/tencildev/tencil/commit/c7b3ce009db8ffef5169647f142eb6662d318d95), [`052d281`](https://github.com/tencildev/tencil/commit/052d28150501e5253de138aef854828ce251d92d), [`f256cda`](https://github.com/tencildev/tencil/commit/f256cda0dc759aced90ed00d67eddd525c421771)]:
  - @tencildev/protocol@0.16.0

## 0.12.0

### Minor Changes

- [#89](https://github.com/tencildev/tencil/pull/89) [`9097cfc`](https://github.com/tencildev/tencil/commit/9097cfce46ab7d18a49de4ceb53129535082da77) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Pick where the agent works on a comment, under the comment box: the current checkout, or a new worktree with a branch of its own, so comments sent at the same time never edit the same files. T3 Code only; the project remembers the pick. The project's screenshot setting is now kept across daemon restarts too.

### Patch Changes

- Updated dependencies [[`9097cfc`](https://github.com/tencildev/tencil/commit/9097cfce46ab7d18a49de4ceb53129535082da77)]:
  - @tencildev/protocol@0.15.0

## 0.11.0

### Minor Changes

- [#75](https://github.com/tencildev/tencil/pull/75) [`a3d58be`](https://github.com/tencildev/tencil/commit/a3d58bef92da5bc3d64f7e0e2bad63738f50a687) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Paste screenshots and other images into a comment or reply to send them along to the agent, up to three at a time.

### Patch Changes

- Updated dependencies [[`a3d58be`](https://github.com/tencildev/tencil/commit/a3d58bef92da5bc3d64f7e0e2bad63738f50a687)]:
  - @tencildev/protocol@0.14.0

## 0.10.0

### Minor Changes

- [#67](https://github.com/tencildev/tencil/pull/67) [`78955cc`](https://github.com/tencildev/tencil/commit/78955cc5436e4f68021804c2c06772fdabcda648) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Comments on pins, for hosts that turn them on (Tencil Cloud): teammates talk in a pin, `@mention` each other, and hand the discussion to the agent with `@tencil`.
  
  - Protocol: `comment` messages, an optional `author` on messages, the `discussion` status, `Member`, and `comments` and `members` in `ready`. `mentionsOf`, `mentionsAgent` and `AGENT_HANDLE` come from the package and from `@tencildev/protocol/mentions`, which has no zod.
  - Bridge: `comments: true` makes a message a comment unless it mentions `@tencil`. A new pin without the tag is a discussion. Tagging it starts the agent with what the team said, and a follow-up tells the agent what the team said since its last turn. Messages get their author from the client's `viewer`, and `members` on a client is sent in `ready`.
  - Overlay: author avatars and names, one name over a person's consecutive messages, comment bubbles, your own messages on the right and everyone else's on the left, highlighted mentions (also while typing, with a tooltip saying what each does), an `@` popup in the comment box, and a neutral "Discussion" pin. The message that handed a pin to the agent glows while the agent works. With comments on, read-only viewers can comment but can't tag `@tencil`. Under your own comment without the tag, "Hand this to Tencil?" turns it into the hand-off with one click (`replaces` on `thread.reply`). Right-click your own comment to edit or delete it (`comment.edit`, `comment.delete`; `edited` on a message); what went to the agent stays.
  
  The local daemon doesn't turn comments on, so nothing changes there.

### Patch Changes

- Updated dependencies [[`78955cc`](https://github.com/tencildev/tencil/commit/78955cc5436e4f68021804c2c06772fdabcda648)]:
  - @tencildev/protocol@0.13.0

## 0.9.0

### Minor Changes

- [#72](https://github.com/tencildev/tencil/pull/72) [`b7938ce`](https://github.com/tencildev/tencil/commit/b7938ce9dfd687667fe4376c1aae60c6b737c051) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - The camera button in the comment box, which attaches a screenshot of the element, is now a setting and off by default: turn it on under Settings, Tools, "Screenshot". It is saved per project, like Batch mode and the ruler. A bridge from before the setting leaves it out, and the button stays off there too.

### Patch Changes

- [#68](https://github.com/tencildev/tencil/pull/68) [`c2f24a5`](https://github.com/tencildev/tencil/commit/c2f24a53bec0aa1c79d7c9db2b89012b88447c73) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Add the messages Tencil Cloud uses on a page without a build, where the
  browser extension loads the overlay: `branch.select` from the client,
  `branch.choices` and `site.linked` from the host. `project.unknown` can carry
  `install`, `reason` and `previous`, `project.choices` can carry `install`, and
  `error` can carry a `code` (`SiteErrorCode`). All of it is optional, so the
  protocol version stays 1. The bridge refuses `branch.select`, like
  `project.choices`; a host that links sites handles it first.
- Updated dependencies [[`b7938ce`](https://github.com/tencildev/tencil/commit/b7938ce9dfd687667fe4376c1aae60c6b737c051), [`c2f24a5`](https://github.com/tencildev/tencil/commit/c2f24a53bec0aa1c79d7c9db2b89012b88447c73)]:
  - @tencildev/protocol@0.12.0

## 0.8.0

### Minor Changes

- [#54](https://github.com/tencildev/tencil/pull/54) [`64c16f4`](https://github.com/tencildev/tencil/commit/64c16f4815e9dabf979ec991bf591aa48ed448c1) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Change the model of a thread that already exists. The pin's popover and the comment box for a thread you continue now show the model menu, and the rest of that thread runs on the model you pick. The change shows in the thread as a short note. It works for T3 Code, Codex and Claude Code. With T3 Code builds before orchestration v2, a thread can only switch between the models of its own agent. Claude Code also gets the model menu for new threads, listing Claude Code's own models. Providers opt in with the new `Provider.threadModels` and `SendMessageInput.model`.

### Patch Changes

- Updated dependencies [[`64c16f4`](https://github.com/tencildev/tencil/commit/64c16f4815e9dabf979ec991bf591aa48ed448c1)]:
  - @tencildev/protocol@0.11.0

## 0.7.0

### Minor Changes

- [#45](https://github.com/tencildev/tencil/pull/45) [`1d62856`](https://github.com/tencildev/tencil/commit/1d62856023723c399c6006cc8dc735a83cdc824a) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Screenshots the agent takes while it works now show in the pin's thread, under its reply: browser screenshots from MCP tools and image files it reads, from Claude Code, Codex and T3 Code. Click one to see it full size. The daemon keeps them next to the project's pins, so they're still there after a reload, and drops them with the pin. T3 Code builds on the older orchestration protocol and Ensemble still send text only.

- [#44](https://github.com/tencildev/tencil/pull/44) [`070bd75`](https://github.com/tencildev/tencil/commit/070bd75ce3a0d773460b0c83d55547b8085c7fce) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - T3 Code pins can run on another machine. When T3 Code links to other computers (Settings → Labs → Linked environments), the composer shows a machine picker next to the model picker. The thread starts in the same repository on that machine. Tencil signs in to T3 Code's MCP on its own, so there is nothing to set up. Replies from another machine refresh every few seconds, and screenshots stay on this machine. To keep every pin on this machine, turn off Settings → Agent → Other machines; that also hides the picker.

### Patch Changes

- Updated dependencies [[`1d62856`](https://github.com/tencildev/tencil/commit/1d62856023723c399c6006cc8dc735a83cdc824a), [`070bd75`](https://github.com/tencildev/tencil/commit/070bd75ce3a0d773460b0c83d55547b8085c7fce)]:
  - @tencildev/protocol@0.10.0

## 0.6.1

### Patch Changes

- Updated dependencies [[`c1adb1f`](https://github.com/tencildev/tencil/commit/c1adb1f1f74821a0110c623f72177b104e3378fb)]:
  - @tencildev/protocol@0.9.0

## 0.6.0

### Minor Changes

- [#38](https://github.com/tencildev/tencil/pull/38) [`debe511`](https://github.com/tencildev/tencil/commit/debe511e7935d977843f5237a7a0fd8853d0abe9) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Settings has a new Instructions page: text that goes with every new pin, such as "run the /frontend-design skill first" or "we use Tailwind v4, never inline styles". Write it once for all your projects (saved on this computer) or for one project (saved with its pins). Both go to the agent with the element details, global first.

### Patch Changes

- Updated dependencies [[`debe511`](https://github.com/tencildev/tencil/commit/debe511e7935d977843f5237a7a0fd8853d0abe9)]:
  - @tencildev/protocol@0.8.0

## 0.5.2

### Patch Changes

- Updated dependencies [[`20d2601`](https://github.com/tencildev/tencil/commit/20d2601ffb55570e59b8b5e157ac37808c021420)]:
  - @tencildev/protocol@0.7.0

## 0.5.1

### Patch Changes

- [#21](https://github.com/tencildev/tencil/pull/21) [`0844fdc`](https://github.com/tencildev/tencil/commit/0844fdcc5232e7481c763207ef85f51c080d5842) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Add the person's preferences (theme and shortcuts):
  `preferences.update` from the overlay, `preferences` from the host. Add
  `project.source` (how the page's project was found) and `project.choices`
  (projects to switch to). The bridge refuses `preferences.update` and
  `project.choices`; a host that supports them handles them first, as the
  local daemon does.
- Updated dependencies [[`0844fdc`](https://github.com/tencildev/tencil/commit/0844fdcc5232e7481c763207ef85f51c080d5842)]:
  - @tencildev/protocol@0.6.0

## 0.5.0

### Minor Changes

- [#13](https://github.com/tencildev/tencil/pull/13) [`f128982`](https://github.com/tencildev/tencil/commit/f12898249a42cbe715799e023d32b7dc505297ea) Thanks [@arjendevos](https://github.com/arjendevos)! - Providers can mark a thread they start for a pin `archivable` and implement `archive`
  and `reopen`. The bridge archives such a thread once all its pins are resolved or deleted, and
  reopens it when one is reopened or replied to.

### Patch Changes

- Updated dependencies [[`f128982`](https://github.com/tencildev/tencil/commit/f12898249a42cbe715799e023d32b7dc505297ea)]:
  - @tencildev/protocol@0.5.0

## 0.4.0

### Minor Changes

- [#10](https://github.com/tencildev/tencil/pull/10) [`f205605`](https://github.com/tencildev/tencil/commit/f2056058b7cb2fed6e3dd8571ace61aadd818c0e) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Updates: `ready` can carry an `UpdateStatus` (`update`), pushed again as an `update` message, and the overlay sends `update.start`. The bridge takes an `update` option for it; without one (Tencil Cloud) it leaves the field out and refuses `update.start`. `@tencildev/testing` adds `FakeRegistry`, a stand-in npm registry.

### Patch Changes

- Updated dependencies [[`ca2b067`](https://github.com/tencildev/tencil/commit/ca2b067663d4ca552fd24d8bf48fbf5f41b29500), [`f205605`](https://github.com/tencildev/tencil/commit/f2056058b7cb2fed6e3dd8571ace61aadd818c0e)]:
  - @tencildev/protocol@0.4.0

## 0.3.0

### Minor Changes

- [#6](https://github.com/tencildev/tencil/pull/6) [`25749e6`](https://github.com/tencildev/tencil/commit/25749e6d21588ab8a149525e2b957701f1a7c5a6) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Measure spacing in the overlay. While picking, the hovered element shows its padding, margin and flex or grid gap with their values (and the Tailwind class that sets them). Hold Alt to see the distances to its parent, or, with a comment open, to any other element; Alt-click to send those distances with the comment. With the ruler on, it also works outside comment mode: hold Alt (Option on a Mac) anywhere to measure, Alt-click to select an element to measure from, and press C to comment on it with that spacing. The ruler button in the toolbar, or `R`, turns this on (it starts off), and the project setting `ruler` (on by default) hides it altogether. Pins now carry the element's box model (`ElementContext.box`) and any measured spacing (`ElementContext.spacing`), and the bridge puts both in the prompt.

### Patch Changes

- Updated dependencies [[`25749e6`](https://github.com/tencildev/tencil/commit/25749e6d21588ab8a149525e2b957701f1a7c5a6)]:
  - @tencildev/protocol@0.3.0

## 0.2.0

### Minor Changes

- [#21](https://github.com/tencildev/tencil/pull/21) [`1ead5ab`](https://github.com/tencildev/tencil/commit/1ead5ab4b67f611d25b83b3383a3a59391354ad0) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - What Tencil Cloud needs from the wire and the bridge. The protocol gains the build a cloud preview reports (`BuildInfo`), sign-in (`auth.required`, `CloudSignIn`, `Viewer`), a run's delivery (`Delivery`: queued, pushed, deploying, live) and its steps (`ThreadStep`), and `ThreadSink.delivery` and `ThreadSink.step`. The bridge stores and broadcasts delivery and steps on a provider thread's pins, starts a turn's steps afresh on a reply, and keeps page content from closing the prompt's context block.

### Patch Changes

- Updated dependencies [[`1ead5ab`](https://github.com/tencildev/tencil/commit/1ead5ab4b67f611d25b83b3383a3a59391354ad0)]:
  - @tencildev/protocol@0.2.0

## 0.1.0

### Minor Changes

- [#15](https://github.com/tencildev/tencil/pull/15) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - First npm release of the packages behind Tencil's daemon: `@tencildev/protocol` (wire schemas and the `Provider` interface), `@tencildev/bridge` (pins, prompt rendering and provider wiring, with storage and provider creation injectable) and `@tencildev/testing` (a fake provider, a fake T3 Code server and a fake Claude Agent SDK).

### Patch Changes

- Updated dependencies [[`de32e5f`](https://github.com/tencildev/tencil/commit/de32e5f59d5fe626af290350219c5a23ef340f59)]:
  - @tencildev/protocol@0.1.0
