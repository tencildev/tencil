# @tencildev/testing

## 0.11.0

### Minor Changes

- [#117](https://github.com/tencildev/tencil/pull/117) [`9f92645`](https://github.com/tencildev/tencil/commit/9f92645adb6d16d06efbdd56534c6334223b35a4) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - A reply the agent doesn't take no longer leaves its pin on "Working…". The pin says the reply wasn't sent and why, and the words and images go along with your next reply (an image the agent can't take is left out then, and the pin says so). When the agent was already working on the pin, it carries on. For a host of the bridge: a note after such a message has an id that starts with `UNSENT_NOTE`, and `isUnsent` tells which messages it's about. The fakes for tests can refuse a message: `failSend` on `FakeAgentProvider`, `refuse` on `FakeT3Server`.

- [#104](https://github.com/tencildev/tencil/pull/104) [`7ca4c33`](https://github.com/tencildev/tencil/commit/7ca4c33bbdd88509109b5d4832ae03f03aac8688) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - With another T3 Code machine picked, the composer now names the model that will run instead of "Default model": the project's own default on that machine, else this machine's default if it has that model, else the first model it lists. T3 Code does not share a default set for that whole machine, so that one is no longer used: set it on the project there, or pick a model. A thread no longer fails to start there when that machine has no default model.

### Patch Changes

- [#118](https://github.com/tencildev/tencil/pull/118) [`dae5793`](https://github.com/tencildev/tencil/commit/dae5793b17a3bd6cf2c9cab1e685aaddb7adf540) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - This machine no longer offers the models of an agent T3 Code reports as signed out, nor picks one as the default, as was already the case for a linked machine. Before, one that was signed out without being in an error state, such as Antigravity, could still be chosen. Its models are back once you sign in again.
- Updated dependencies [[`9f92645`](https://github.com/tencildev/tencil/commit/9f92645adb6d16d06efbdd56534c6334223b35a4), [`377e333`](https://github.com/tencildev/tencil/commit/377e33313f2cbaaa088580255aa21bfd3fbb5f2f), [`aa00ea9`](https://github.com/tencildev/tencil/commit/aa00ea90f1d9ccfc4558b1665450edbecf3e2edf), [`b4504fe`](https://github.com/tencildev/tencil/commit/b4504fe45e6fccb3b21b32bcab1f2a730c412ec2)]:
  - @tencildev/protocol@0.18.0

## 0.10.0

### Minor Changes

- [#103](https://github.com/tencildev/tencil/pull/103) [`f89a8c5`](https://github.com/tencildev/tencil/commit/f89a8c5a0351bb2f90c4f521d8f1ce524a099a1b) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - When a T3 Code machine doesn't have the project yet, the pin now offers to clone it there. It suggests a folder next to that machine's other repositories, which you can change. Once the clone is done, T3 Code has the project and the agent starts on your comment (or on the whole batch).

### Patch Changes

- Updated dependencies [[`f89a8c5`](https://github.com/tencildev/tencil/commit/f89a8c5a0351bb2f90c4f521d8f1ce524a099a1b)]:
  - @tencildev/protocol@0.17.0

## 0.9.0

### Minor Changes

- [#92](https://github.com/tencildev/tencil/pull/92) [`052d281`](https://github.com/tencildev/tencil/commit/052d28150501e5253de138aef854828ce251d92d) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Pick a model for a T3 Code thread on another machine: the composer lists that machine's models instead of saying it runs its default. It no longer offers screenshots or pasted images for a comment or reply that goes to another machine, since T3 Code can't send them there yet. When that machine can't say which models it has as the thread starts, the thread doesn't start, rather than run a model other than the one picked.

- [#90](https://github.com/tencildev/tencil/pull/90) [`f256cda`](https://github.com/tencildev/tencil/commit/f256cda0dc759aced90ed00d67eddd525c421771) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - The T3 Code machine picker has Auto balance, the same as T3 Code's own: when it's on in T3 Code, a new pin starts on the machine T3 Code would pick, weighted by the machine weights set there. Machines where an agent is already working in the same repository are left out, so two comments no longer have agents editing the same files (agents in a worktree of their own don't count). A pin that runs on another machine shows that machine's name in its header and in the pin list.

### Patch Changes

- Updated dependencies [[`c7b3ce0`](https://github.com/tencildev/tencil/commit/c7b3ce009db8ffef5169647f142eb6662d318d95), [`052d281`](https://github.com/tencildev/tencil/commit/052d28150501e5253de138aef854828ce251d92d), [`f256cda`](https://github.com/tencildev/tencil/commit/f256cda0dc759aced90ed00d67eddd525c421771)]:
  - @tencildev/protocol@0.16.0

## 0.8.0

### Minor Changes

- [#89](https://github.com/tencildev/tencil/pull/89) [`9097cfc`](https://github.com/tencildev/tencil/commit/9097cfce46ab7d18a49de4ceb53129535082da77) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Pick where the agent works on a comment, under the comment box: the current checkout, or a new worktree with a branch of its own, so comments sent at the same time never edit the same files. T3 Code only; the project remembers the pick. The project's screenshot setting is now kept across daemon restarts too.

### Patch Changes

- Updated dependencies [[`9097cfc`](https://github.com/tencildev/tencil/commit/9097cfce46ab7d18a49de4ceb53129535082da77)]:
  - @tencildev/protocol@0.15.0

## 0.7.3

### Patch Changes

- Updated dependencies [[`a3d58be`](https://github.com/tencildev/tencil/commit/a3d58bef92da5bc3d64f7e0e2bad63738f50a687)]:
  - @tencildev/protocol@0.14.0

## 0.7.2

### Patch Changes

- Updated dependencies [[`78955cc`](https://github.com/tencildev/tencil/commit/78955cc5436e4f68021804c2c06772fdabcda648)]:
  - @tencildev/protocol@0.13.0

## 0.7.1

### Patch Changes

- Updated dependencies [[`b7938ce`](https://github.com/tencildev/tencil/commit/b7938ce9dfd687667fe4376c1aae60c6b737c051), [`c2f24a5`](https://github.com/tencildev/tencil/commit/c2f24a53bec0aa1c79d7c9db2b89012b88447c73)]:
  - @tencildev/protocol@0.12.0

## 0.7.0

### Minor Changes

- [#54](https://github.com/tencildev/tencil/pull/54) [`64c16f4`](https://github.com/tencildev/tencil/commit/64c16f4815e9dabf979ec991bf591aa48ed448c1) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Change the model of a thread that already exists. The pin's popover and the comment box for a thread you continue now show the model menu, and the rest of that thread runs on the model you pick. The change shows in the thread as a short note. It works for T3 Code, Codex and Claude Code. With T3 Code builds before orchestration v2, a thread can only switch between the models of its own agent. Claude Code also gets the model menu for new threads, listing Claude Code's own models. Providers opt in with the new `Provider.threadModels` and `SendMessageInput.model`.

### Patch Changes

- Updated dependencies [[`64c16f4`](https://github.com/tencildev/tencil/commit/64c16f4815e9dabf979ec991bf591aa48ed448c1)]:
  - @tencildev/protocol@0.11.0

## 0.6.0

### Minor Changes

- [#45](https://github.com/tencildev/tencil/pull/45) [`1d62856`](https://github.com/tencildev/tencil/commit/1d62856023723c399c6006cc8dc735a83cdc824a) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Screenshots the agent takes while it works now show in the pin's thread, under its reply: browser screenshots from MCP tools and image files it reads, from Claude Code, Codex and T3 Code. Click one to see it full size. The daemon keeps them next to the project's pins, so they're still there after a reload, and drops them with the pin. T3 Code builds on the older orchestration protocol and Ensemble still send text only.

- [#44](https://github.com/tencildev/tencil/pull/44) [`070bd75`](https://github.com/tencildev/tencil/commit/070bd75ce3a0d773460b0c83d55547b8085c7fce) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - T3 Code pins can run on another machine. When T3 Code links to other computers (Settings → Labs → Linked environments), the composer shows a machine picker next to the model picker. The thread starts in the same repository on that machine. Tencil signs in to T3 Code's MCP on its own, so there is nothing to set up. Replies from another machine refresh every few seconds, and screenshots stay on this machine. To keep every pin on this machine, turn off Settings → Agent → Other machines; that also hides the picker.

### Patch Changes

- Updated dependencies [[`1d62856`](https://github.com/tencildev/tencil/commit/1d62856023723c399c6006cc8dc735a83cdc824a), [`070bd75`](https://github.com/tencildev/tencil/commit/070bd75ce3a0d773460b0c83d55547b8085c7fce)]:
  - @tencildev/protocol@0.10.0

## 0.5.0

### Minor Changes

- [#34](https://github.com/tencildev/tencil/pull/34) [`c1adb1f`](https://github.com/tencildev/tencil/commit/c1adb1f1f74821a0110c623f72177b104e3378fb) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - See what the agent is doing while a pin works. The thread shows a live clock, Stop and the
  newest tool calls ("Reading app.tsx", "Ran pnpm test") as they happen; once the turn is done
  they fold into one line, such as "Read 3 files, edited 2 files · 13s", that opens the full
  list. Hover a working pin to see the same activity without opening it. Claude Code and T3 Code
  report their tool calls. `ThreadStep` gains an optional `kind` (`read`, `search`, `edit`,
  `command`, `web`, `agent` or `tool`) for its icon, and `FakeT3Server` takes `tools`: tool calls
  each V2 turn makes before it replies.

### Patch Changes

- Updated dependencies [[`c1adb1f`](https://github.com/tencildev/tencil/commit/c1adb1f1f74821a0110c623f72177b104e3378fb)]:
  - @tencildev/protocol@0.9.0

## 0.4.2

### Patch Changes

- Updated dependencies [[`debe511`](https://github.com/tencildev/tencil/commit/debe511e7935d977843f5237a7a0fd8853d0abe9)]:
  - @tencildev/protocol@0.8.0

## 0.4.1

### Patch Changes

- [#36](https://github.com/tencildev/tencil/pull/36) [`1909cae`](https://github.com/tencildev/tencil/commit/1909cae427e48bb2ca9b22e124baa245b3f8c65b) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Codex no longer closes for being idle while Tencil is still starting a thread or waiting on an answer from it. `FakeCodexAppServer` gets `answerDelayMs` to answer slowly, like a busy machine.
- Updated dependencies [[`20d2601`](https://github.com/tencildev/tencil/commit/20d2601ffb55570e59b8b5e157ac37808c021420)]:
  - @tencildev/protocol@0.7.0

## 0.4.0

### Minor Changes

- [#24](https://github.com/tencildev/tencil/pull/24) [`5989fc4`](https://github.com/tencildev/tencil/commit/5989fc4058f6b339d31dfd2a9b5c0998af2439b8) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Send pins to Codex directly, next to T3 Code, Claude Code and Ensemble. The daemon runs
  `codex app-server` under your own Codex install and login, the CLI or the desktop app's
  copy, and each pin is a Codex thread you can continue with `codex resume <id>`. Pick it
  with `--provider codex` or in a project's settings; `--model`, the model picker and
  `--runtime-mode` all apply. `@tencildev/testing` gains `FakeCodexAppServer`.

## 0.3.1

### Patch Changes

- Updated dependencies [[`0844fdc`](https://github.com/tencildev/tencil/commit/0844fdcc5232e7481c763207ef85f51c080d5842)]:
  - @tencildev/protocol@0.6.0

## 0.3.0

### Minor Changes

- [#14](https://github.com/tencildev/tencil/pull/14) [`8491e40`](https://github.com/tencildev/tencil/commit/8491e4036f2fe7020d26d00df7b0a59b66630c99) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Add Ensemble as an agent provider through its public local API. Keep the Ensemble
  app running and allow Tencil once when pairing. Pages map to Ensemble threads by
  dev server port, including forwarded ports; each pin creates a separate chat on
  the same checkout. Pages served from an Ensemble project's own folder start a new
  thread per pin, archived when the pin is resolved and reopened with it. Stream messages and tool steps over a shared, resumable feed.

### Patch Changes

- Updated dependencies [[`f128982`](https://github.com/tencildev/tencil/commit/f12898249a42cbe715799e023d32b7dc505297ea)]:
  - @tencildev/protocol@0.5.0

## 0.2.0

### Minor Changes

- [#10](https://github.com/tencildev/tencil/pull/10) [`f205605`](https://github.com/tencildev/tencil/commit/f2056058b7cb2fed6e3dd8571ace61aadd818c0e) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Updates: `ready` can carry an `UpdateStatus` (`update`), pushed again as an `update` message, and the overlay sends `update.start`. The bridge takes an `update` option for it; without one (Tencil Cloud) it leaves the field out and refuses `update.start`. `@tencildev/testing` adds `FakeRegistry`, a stand-in npm registry.

### Patch Changes

- Updated dependencies [[`ca2b067`](https://github.com/tencildev/tencil/commit/ca2b067663d4ca552fd24d8bf48fbf5f41b29500), [`f205605`](https://github.com/tencildev/tencil/commit/f2056058b7cb2fed6e3dd8571ace61aadd818c0e)]:
  - @tencildev/protocol@0.4.0

## 0.1.2

### Patch Changes

- Updated dependencies [[`25749e6`](https://github.com/tencildev/tencil/commit/25749e6d21588ab8a149525e2b957701f1a7c5a6)]:
  - @tencildev/protocol@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [[`1ead5ab`](https://github.com/tencildev/tencil/commit/1ead5ab4b67f611d25b83b3383a3a59391354ad0)]:
  - @tencildev/protocol@0.2.0

## 0.1.0

### Minor Changes

- [#15](https://github.com/tencildev/tencil/pull/15) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - First npm release of the packages behind Tencil's daemon: `@tencildev/protocol` (wire schemas and the `Provider` interface), `@tencildev/bridge` (pins, prompt rendering and provider wiring, with storage and provider creation injectable) and `@tencildev/testing` (a fake provider, a fake T3 Code server and a fake Claude Agent SDK).

### Patch Changes

- Updated dependencies [[`de32e5f`](https://github.com/tencildev/tencil/commit/de32e5f59d5fe626af290350219c5a23ef340f59)]:
  - @tencildev/protocol@0.1.0
