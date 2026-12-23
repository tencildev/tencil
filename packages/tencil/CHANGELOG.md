# tencil

## 0.25.2

### Patch Changes

- [#121](https://github.com/tencildev/tencil/pull/121) [`efbc75e`](https://github.com/tencildev/tencil/commit/efbc75e797e33290db3399b4a4272e9338e1fe0e) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - When Tencil asks which project a page is, you can type to search right away. On a page that already had the focus on something, such as a button, the first letters went to the shortcuts instead, and `C` closed the list. A field you are typing in keeps the focus, and Escape leaves the search box. What you type in Tencil also keeps going when the page builds itself again while it loads.

## 0.25.1

### Patch Changes

- [#119](https://github.com/tencildev/tencil/pull/119) [`206c543`](https://github.com/tencildev/tencil/commit/206c54398aebe50bce211848a7113e690ad9c3a4) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - On Windows, `tencil start` and `tencil stop` no longer hang when the Task Scheduler doesn't answer. They look up the login service there, and now go on without it after 5 seconds.

## 0.25.0

### Minor Changes

- [#104](https://github.com/tencildev/tencil/pull/104) [`7ca4c33`](https://github.com/tencildev/tencil/commit/7ca4c33bbdd88509109b5d4832ae03f03aac8688) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - With another T3 Code machine picked, the composer now names the model that will run instead of "Default model": the project's own default on that machine, else this machine's default if it has that model, else the first model it lists. T3 Code does not share a default set for that whole machine, so that one is no longer used: set it on the project there, or pick a model. A thread no longer fails to start there when that machine has no default model.

- [#117](https://github.com/tencildev/tencil/pull/117) [`aa00ea9`](https://github.com/tencildev/tencil/commit/aa00ea90f1d9ccfc4558b1665450edbecf3e2edf) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - A pin whose agent never started now has a "Try again" button. It sends the same comment, element and images again, to the agent, model and machine you have picked now, so you no longer have to delete the pin and write the comment again. The images are kept in memory, so they're gone after Tencil restarts. A host of the bridge turns it on with `retry`; it adds the `thread.retry` message and `retry` in `ready`.

- [#117](https://github.com/tencildev/tencil/pull/117) [`b4504fe`](https://github.com/tencildev/tencil/commit/b4504fe45e6fccb3b21b32bcab1f2a730c412ec2) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - The comment box and a pin's reply box can say that the agent can't start, and why, before you send your comment: a quiet line under what you write, with its addresses as links. Where pins have team comments it shows once you mention `@tencil`. For a host of the bridge: set `agentUnavailable` on a client, and change or clear it with `setAgentUnavailable`. It adds `agentUnavailable` in `ready` and the `agent.unavailable` message. Tencil on your own computer doesn't use it.

### Patch Changes

- [#117](https://github.com/tencildev/tencil/pull/117) [`ec958ad`](https://github.com/tencildev/tencil/commit/ec958ad3a0cabd77af499b0be75dee3d7594f46b) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - The Edit and Delete menu on your own comment now also closes when you click in an iframe on the page.

- [#117](https://github.com/tencildev/tencil/pull/117) [`aafeca2`](https://github.com/tencildev/tencil/commit/aafeca225bef112234d94cce7f8155d8dfa9e176) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Closing the Edit and Delete menu on your own comment with Escape puts you back on that comment, so you can go on with the keyboard. Tab now closes the menu too, instead of moving on behind it.

- [#117](https://github.com/tencildev/tencil/pull/117) [`6dfe669`](https://github.com/tencildev/tencil/commit/6dfe669d925c248f46d9147d38e9b83759245120) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - What you do while a comment is still being saved now stays as you left it. Pressing Escape in that moment ends commenting: Tencil no longer goes back to picking elements in batch mode, or opens the new pin. A comment you start on another element meanwhile keeps its text and can be sent right away. A comment that can't be sent, because Tencil isn't connected, stays in its box to try again, and a pin always lands on the page you picked its element on.

- [#118](https://github.com/tencildev/tencil/pull/118) [`dae5793`](https://github.com/tencildev/tencil/commit/dae5793b17a3bd6cf2c9cab1e685aaddb7adf540) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - This machine no longer offers the models of an agent T3 Code reports as signed out, nor picks one as the default, as was already the case for a linked machine. Before, one that was signed out without being in an error state, such as Antigravity, could still be chosen. Its models are back once you sign in again.

- [#117](https://github.com/tencildev/tencil/pull/117) [`2372bd3`](https://github.com/tencildev/tencil/commit/2372bd370cc02b041615d0961a9d66a3b9aaf049) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - A pin's panel no longer gets shorter while the mouse is on it, for example when the agent finishes. Low on the page that moved its buttons, so a click on Delete, Resolve or Close could land on the page and close the panel instead.

- [#117](https://github.com/tencildev/tencil/pull/117) [`a276412`](https://github.com/tencildev/tencil/commit/a276412b449293eb9bd4f346befd4187d72b8143) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - A comment for an existing thread is no longer lost when the model you picked for that thread can't be switched, for example because the agent is offline. It stays on its pin with the reason, and goes along with your next reply, on the model the thread is already on.

- [#117](https://github.com/tencildev/tencil/pull/117) [`9f92645`](https://github.com/tencildev/tencil/commit/9f92645adb6d16d06efbdd56534c6334223b35a4) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - A reply the agent doesn't take no longer leaves its pin on "Working…". The pin says the reply wasn't sent and why, and the words and images go along with your next reply (an image the agent can't take is left out then, and the pin says so). When the agent was already working on the pin, it carries on. For a host of the bridge: a note after such a message has an id that starts with `UNSENT_NOTE`, and `isUnsent` tells which messages it's about. The fakes for tests can refuse a message: `failSend` on `FakeAgentProvider`, `refuse` on `FakeT3Server`.

- [#117](https://github.com/tencildev/tencil/pull/117) [`9b67036`](https://github.com/tencildev/tencil/commit/9b67036ff6ac1b650b487e17ca9744329485cb32) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - What you wrote stays when it can't be sent because Tencil isn't connected: the text and pasted images of a reply, a queued comment you change, and your own comment you edit. A new comment you closed with Escape while it was still being saved opens again when it couldn't be sent, once you have nothing else open, set to the same thread and model as before. "Not connected" no longer covers the line that says how to connect again.

- [#118](https://github.com/tencildev/tencil/pull/118) [`377e333`](https://github.com/tencildev/tencil/commit/377e33313f2cbaaa088580255aa21bfd3fbb5f2f) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - A model you picked now also runs on another T3 Code machine that has it but leaves it off its short list, and the composer shows it there. Before, that machine's default ran instead.

- [#117](https://github.com/tencildev/tencil/pull/117) [`4c79b38`](https://github.com/tencildev/tencil/commit/4c79b38fd2ab526fa8c5b6a8d6db2e47ccfdec0f) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - When the agent can't start on a pin, the reason is easier to read and act on: addresses in it are links, and the steps of a turn that failed no longer get a green check. Asking again on a pin that didn't start sends its screenshots along, where pins have comments.

- [#117](https://github.com/tencildev/tencil/pull/117) [`f4448c1`](https://github.com/tencildev/tencil/commit/f4448c176916272c0fd091e581c905c93ec66444) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - On a phone, or any window too narrow for the pins list and a thread next to each other, the thread now opens over the list and stays fully on screen. A thread without an element opened almost entirely off the left edge, and one on an element opened under the list. Closing the thread shows the list again. The list itself no longer runs off the edge of a very narrow window.

## 0.24.0

### Minor Changes

- [#103](https://github.com/tencildev/tencil/pull/103) [`f89a8c5`](https://github.com/tencildev/tencil/commit/f89a8c5a0351bb2f90c4f521d8f1ce524a099a1b) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - When a T3 Code machine doesn't have the project yet, the pin now offers to clone it there. It suggests a folder next to that machine's other repositories, which you can change. Once the clone is done, T3 Code has the project and the agent starts on your comment (or on the whole batch).

### Patch Changes

- [#100](https://github.com/tencildev/tencil/pull/100) [`c51a94f`](https://github.com/tencildev/tencil/commit/c51a94f40e8a66992013fb08a3e0fa0608b04895) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - The Edit and Delete menu on your own comment closes when you click elsewhere in Tencil.

- [#99](https://github.com/tencildev/tencil/pull/99) [`051c057`](https://github.com/tencildev/tencil/commit/051c057bd0b5912e5874be5ea4ef3095b87795e4) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - The workspace and machine menus under the comment box close when you click outside them.

- [#101](https://github.com/tencildev/tencil/pull/101) [`63fce84`](https://github.com/tencildev/tencil/commit/63fce849270a8ec9da4b31ba6750f81eea5b7d35) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Escape closes an open menu of the comment box and keeps the box and what you typed.

- [#93](https://github.com/tencildev/tencil/pull/93) [`1fc6324`](https://github.com/tencildev/tencil/commit/1fc63245389a037e88a9bf126671ec0d8e1b21dc) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - On a machine where more than one person runs T3 Code, Tencil no longer tries to sign in to someone else's T3 Code with a pairing code made in your own. That failed with "That pairing code is unknown, expired, or already used" and left an unused code behind. Tencil now checks that the T3 Code it talks to is yours before it makes a code. When it isn't, reaching other machines says why; point Tencil at your own T3 Code (`--t3-url` or `TENCIL_T3_URL`, or leave both unset to use the one you run).

## 0.23.0

### Minor Changes

- [#49](https://github.com/tencildev/tencil/pull/49) [`c7b3ce0`](https://github.com/tencildev/tencil/commit/c7b3ce009db8ffef5169647f142eb6662d318d95) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Comment on an area instead of one element: in comment mode, drag a box over the page. The agent gets a screenshot of the box, the elements it touches as a tree (with their components, sizes, and how much of each is inside the box), and the space between neighbouring elements with the gap or margins that make it.

- [#91](https://github.com/tencildev/tencil/pull/91) [`22078d2`](https://github.com/tencildev/tencil/commit/22078d2b60a84999bc5b33c9f9493c797c7c04fd) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Select text on the page, then click Comment (or press its shortcut): the comment box opens on the element holding that text, without picking it first. The selected text goes along to the agent.

- [#92](https://github.com/tencildev/tencil/pull/92) [`052d281`](https://github.com/tencildev/tencil/commit/052d28150501e5253de138aef854828ce251d92d) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Pick a model for a T3 Code thread on another machine: the composer lists that machine's models instead of saying it runs its default. It no longer offers screenshots or pasted images for a comment or reply that goes to another machine, since T3 Code can't send them there yet. When that machine can't say which models it has as the thread starts, the thread doesn't start, rather than run a model other than the one picked.

- [#90](https://github.com/tencildev/tencil/pull/90) [`f256cda`](https://github.com/tencildev/tencil/commit/f256cda0dc759aced90ed00d67eddd525c421771) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - The T3 Code machine picker has Auto balance, the same as T3 Code's own: when it's on in T3 Code, a new pin starts on the machine T3 Code would pick, weighted by the machine weights set there. Machines where an agent is already working in the same repository are left out, so two comments no longer have agents editing the same files (agents in a worktree of their own don't count). A pin that runs on another machine shows that machine's name in its header and in the pin list.

## 0.22.0

### Minor Changes

- [#89](https://github.com/tencildev/tencil/pull/89) [`9097cfc`](https://github.com/tencildev/tencil/commit/9097cfce46ab7d18a49de4ceb53129535082da77) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Pick where the agent works on a comment, under the comment box: the current checkout, or a new worktree with a branch of its own, so comments sent at the same time never edit the same files. T3 Code only; the project remembers the pick. The project's screenshot setting is now kept across daemon restarts too.

### Patch Changes

- [#87](https://github.com/tencildev/tencil/pull/87) [`47f9e66`](https://github.com/tencildev/tencil/commit/47f9e669c1cfb98418ce0b451773617df2bb6d12) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Overlay: Enter in the empty reply box answers "Hand this to Tencil?" with Yes, and the Yes button shows the Enter key.

- [#88](https://github.com/tencildev/tencil/pull/88) [`1299281`](https://github.com/tencildev/tencil/commit/1299281fcf4ddbf17b8a6df8ccd02963c7c387ec) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Tencil Cloud: a pin that was pushed can say why it is not live yet, such as a host that never tells GitHub about its deploys.

## 0.21.0

### Minor Changes

- [#79](https://github.com/tencildev/tencil/pull/79) [`eff7d76`](https://github.com/tencildev/tencil/commit/eff7d76f0c0bd7f8e9562e606fea4b51ffb13fdf) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - On a site with Tencil built in, a click on the Tencil browser extension now puts "Tencil Cloud" in the comment box's switch, next to "This computer": the overlay that is on the page hears that the extension is there. Before, the switch only showed on pages where the extension loaded the overlay itself. The next click takes Tencil Cloud away again and leaves the page's own overlay as it is. This needs an extension from this release on; with an older one nothing changes.
  
  In the extension's popup, after "Missing a repository? Add it on GitHub", you no longer go back and press Refresh: once GitHub is done and your repositories changed, the extension brings you back to your site with the popup open on the new list, and closes the tab GitHub was in.

- [#75](https://github.com/tencildev/tencil/pull/75) [`a3d58be`](https://github.com/tencildev/tencil/commit/a3d58bef92da5bc3d64f7e0e2bad63738f50a687) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Paste screenshots and other images into a comment or reply to send them along to the agent, up to three at a time.

### Patch Changes

- [#85](https://github.com/tencildev/tencil/pull/85) [`401045d`](https://github.com/tencildev/tencil/commit/401045d3a1a05c0868104678adee70df538a84c7) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - File links in an agent's reply, such as `[setup-steps-card.tsx](/path/to/setup-steps-card.tsx)`, no longer show as raw Markdown in the overlay. The file name shows as code, with the full path when you hover over it.

## 0.20.2

### Patch Changes

- [#80](https://github.com/tencildev/tencil/pull/80) [`bcba026`](https://github.com/tencildev/tencil/commit/bcba0269bcb814cb01739379801e7dac2a6a7b90) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Shortcuts keep working after a click on a button in a thread or the pins list. The button kept the focus, so C no longer started a comment and Escape no longer closed the thread until you clicked the page.

- [#81](https://github.com/tencildev/tencil/pull/81) [`9d14692`](https://github.com/tencildev/tencil/commit/9d14692d167f7a2df4bb635e161c05e6855078e6) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Typing in a comment or reply works on a page with keyboard shortcuts of its own. A page that uses a letter as a shortcut (C to comment, say) took that letter when you typed it in Tencil, so it never showed up. Keys typed in a field of the overlay are now the overlay's own.

- [#78](https://github.com/tencildev/tencil/pull/78) [`8051b0e`](https://github.com/tencildev/tencil/commit/8051b0e92a89b118b4aa448dbe6c7391a6b794c2) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Open in T3 Code now opens the thread in the T3 Code desktop app instead of the browser, also for threads on a linked machine. Pins made before this update keep their browser link.

## 0.20.1

### Patch Changes

- [#77](https://github.com/tencildev/tencil/pull/77) [`cc16e23`](https://github.com/tencildev/tencil/commit/cc16e23347509b68189977bc030c131faed86713) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - A comment you are typing no longer disappears when the page draws the element under it again, as a list that updates by itself does. The comment box follows the new element, and stays where it was when the element is gone.

## 0.20.0

### Minor Changes

- [#67](https://github.com/tencildev/tencil/pull/67) [`bfdcb92`](https://github.com/tencildev/tencil/commit/bfdcb928f397fc845d917db9b8f30322f457c4ed) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Link to a pin: the link button in a pin's header copies its page's address with `?tencil-pin=<id>`, and opening that link opens the pin as soon as the overlay has loaded (after signing in, on Tencil Cloud). The parameter is taken out of the address right away. Pin titles in the inbox show their element as a chip, like the pin's header.

- [#67](https://github.com/tencildev/tencil/pull/67) [`78955cc`](https://github.com/tencildev/tencil/commit/78955cc5436e4f68021804c2c06772fdabcda648) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Comments on pins, for hosts that turn them on (Tencil Cloud): teammates talk in a pin, `@mention` each other, and hand the discussion to the agent with `@tencil`.
  
  - Protocol: `comment` messages, an optional `author` on messages, the `discussion` status, `Member`, and `comments` and `members` in `ready`. `mentionsOf`, `mentionsAgent` and `AGENT_HANDLE` come from the package and from `@tencildev/protocol/mentions`, which has no zod.
  - Bridge: `comments: true` makes a message a comment unless it mentions `@tencil`. A new pin without the tag is a discussion. Tagging it starts the agent with what the team said, and a follow-up tells the agent what the team said since its last turn. Messages get their author from the client's `viewer`, and `members` on a client is sent in `ready`.
  - Overlay: author avatars and names, one name over a person's consecutive messages, comment bubbles, your own messages on the right and everyone else's on the left, highlighted mentions (also while typing, with a tooltip saying what each does), an `@` popup in the comment box, and a neutral "Discussion" pin. The message that handed a pin to the agent glows while the agent works. With comments on, read-only viewers can comment but can't tag `@tencil`. Under your own comment without the tag, "Hand this to Tencil?" turns it into the hand-off with one click (`replaces` on `thread.reply`). Right-click your own comment to edit or delete it (`comment.edit`, `comment.delete`; `edited` on a message); what went to the agent stays.
  
  The local daemon doesn't turn comments on, so nothing changes there.

### Patch Changes

- [#67](https://github.com/tencildev/tencil/pull/67) [`fcaec6d`](https://github.com/tencildev/tencil/commit/fcaec6d11e973868f08fba222da9183b2d2c5c08) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - When signing in from the browser extension fails, its popup links to Tencil Cloud, so you can sign out there of an account that doesn't match your GitHub account. A page that was open while the extension updated now asks for a refresh, instead of connecting to Tencil Cloud forever and losing your comment.

- [#67](https://github.com/tencildev/tencil/pull/67) [`f9c031a`](https://github.com/tencildev/tencil/commit/f9c031acd96e38e553c3a1e71aa5137e80b6c227) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - The settings link to Tencil Cloud, under "Tencil", and show who you are signed in as.

## 0.19.0

### Minor Changes

- [#68](https://github.com/tencildev/tencil/pull/68) [`a601012`](https://github.com/tencildev/tencil/commit/a6010124dd16b4d4273d494249700501666eada1) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - The "This computer" / "Tencil Cloud" switch is now two small icons in the comment box's toolbar, instead of a row of its own. With "This computer" picked, the machine picker sits right beside it and opens as a menu of its own over the page, so the comment box keeps its size.

- [#68](https://github.com/tencildev/tencil/pull/68) [`258a61a`](https://github.com/tencildev/tencil/commit/258a61a85263bce7bd21386c10eb657f7a476e35) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - The Tencil browser extension works without a daemon: on a page where none runs, it loads its bundled overlay and reaches Tencil Cloud. You sign in with GitHub in a popup under the extension's toolbar button, say once which repository and branch the site is built from, confirm the link, and changes are made using pull requests. On such a site a click on the toolbar button opens that popup, with the link, your account and "Turn off Tencil for this site". The sign-in in that popup also offers "Use this computer instead": it says how to start Tencil on your computer, and moves the page there once it runs. The token stays in the extension and the popup is out of the page's reach, so a site never learns your repositories and can't click for you. Tencil Cloud works on `https` pages and on sites on your computer. A linked site that isn't on your computer loads Tencil again by itself once you allow the extension on it in Chrome. With a daemon running, the extension does what it did before.
  
  The extension asks for more than the published one: `identity` (the sign-in window), access to `https://cloud.tencil.dev`, and, only when you allow a linked site in Chrome, access to that `https` site. Access to cloud.tencil.dev is new for people who have the extension, so Chrome turns it off after this update until they accept.

- [#68](https://github.com/tencildev/tencil/pull/68) [`d583110`](https://github.com/tencildev/tencil/commit/d5831108e159165d32434efc31317edad97dcfaf) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - The overlay can reach Tencil Cloud through the Tencil browser extension, on a page that was not built for Tencil Cloud and has no daemon. The extension holds the connection and the sign-in, so the page never sees the token: the overlay passes its messages to the extension instead of opening a socket. While the extension needs you (to sign in, or to say which repository and branch the site is built from), the toolbar says so and opens the extension's setup window. Settings shows what the site is linked to, with Change, and Sign out opens that window too. Through the extension, Settings has no Instructions page: a site can't leave instructions for later runs. The comment box has no machine picker there either: Tencil Cloud runs on machines of its own. Pages with a daemon or a Tencil Cloud build work as before.

- [#68](https://github.com/tencildev/tencil/pull/68) [`6ee09ca`](https://github.com/tencildev/tencil/commit/6ee09cabb520c6e7f5e3667fb410c4b49aaa6185) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - With the Tencil browser extension on a page that has a daemon, the comment box has a switch: "This computer" or "Tencil Cloud". One comment changes the files on your machine, the next one is made using a pull request. The pins of both show in one list, the ones Tencil Cloud runs with a cloud icon, and a reply goes where its pin runs. Nothing goes to Tencil Cloud until you pick it; after that the site remembers it, and the switch stays where you left it. With the switch on "Tencil Cloud" the toolbar says how Tencil Cloud is doing, and Settings shows what the site is linked to there, with Change. Batches, the thread, model and machine pickers stay the daemon's. Without the extension, or with an extension from before this, nothing changes.

- [#72](https://github.com/tencildev/tencil/pull/72) [`b7938ce`](https://github.com/tencildev/tencil/commit/b7938ce9dfd687667fe4376c1aae60c6b737c051) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - The camera button in the comment box, which attaches a screenshot of the element, is now a setting and off by default: turn it on under Settings, Tools, "Screenshot". It is saved per project, like Batch mode and the ruler. A bridge from before the setting leaves it out, and the button stays off there too.

### Patch Changes

- [#68](https://github.com/tencildev/tencil/pull/68) [`0b5f972`](https://github.com/tencildev/tencil/commit/0b5f97240f6418b92fdfd7af1430343fafc7f48b) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - A long reason why a run didn't start (such as no credits left, with where to get them) no longer runs into the line below it in the thread.

- [#68](https://github.com/tencildev/tencil/pull/68) [`a688f76`](https://github.com/tencildev/tencil/commit/a688f761621021ef8f3be7d7c63cd5df8d84bb12) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - The overlay keeps its styles on a page whose Content-Security-Policy refuses inline styles (such as `style-src 'self'`) and passes no nonce. Before, the overlay was on the page without any style there.

- [#73](https://github.com/tencildev/tencil/pull/73) [`b16fc4f`](https://github.com/tencildev/tencil/commit/b16fc4f75898f950b872e777a88f5554bbb887c8) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - The Update button in the overlay's settings names the step it's on: "Installing…", "Waiting…" while running threads finish, then "Restarting…". Before, it said "Updating…" the whole time.

## 0.18.0

### Minor Changes

- [#54](https://github.com/tencildev/tencil/pull/54) [`64c16f4`](https://github.com/tencildev/tencil/commit/64c16f4815e9dabf979ec991bf591aa48ed448c1) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Change the model of a thread that already exists. The pin's popover and the comment box for a thread you continue now show the model menu, and the rest of that thread runs on the model you pick. The change shows in the thread as a short note. It works for T3 Code, Codex and Claude Code. With T3 Code builds before orchestration v2, a thread can only switch between the models of its own agent. Claude Code also gets the model menu for new threads, listing Claude Code's own models. Providers opt in with the new `Provider.threadModels` and `SendMessageInput.model`.

### Patch Changes

- [#71](https://github.com/tencildev/tencil/pull/71) [`8bf2556`](https://github.com/tencildev/tencil/commit/8bf25562e35db2f0e616d9b9609c965f148c5157) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - The Update button in the overlay's settings shows up soon after a release. The daemon now looks for a new Tencil about once an hour instead of once a day, and also when a page connects (at most once every ten minutes). Before, a daemon that started just before a release only saw it a day later.

## 0.17.0

### Minor Changes

- [#45](https://github.com/tencildev/tencil/pull/45) [`1d62856`](https://github.com/tencildev/tencil/commit/1d62856023723c399c6006cc8dc735a83cdc824a) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Screenshots the agent takes while it works now show in the pin's thread, under its reply: browser screenshots from MCP tools and image files it reads, from Claude Code, Codex and T3 Code. Click one to see it full size. The daemon keeps them next to the project's pins, so they're still there after a reload, and drops them with the pin. T3 Code builds on the older orchestration protocol and Ensemble still send text only.

- [#44](https://github.com/tencildev/tencil/pull/44) [`070bd75`](https://github.com/tencildev/tencil/commit/070bd75ce3a0d773460b0c83d55547b8085c7fce) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - T3 Code pins can run on another machine. When T3 Code links to other computers (Settings → Labs → Linked environments), the composer shows a machine picker next to the model picker. The thread starts in the same repository on that machine. Tencil signs in to T3 Code's MCP on its own, so there is nothing to set up. Replies from another machine refresh every few seconds, and screenshots stay on this machine. To keep every pin on this machine, turn off Settings → Agent → Other machines; that also hides the picker.

## 0.16.0

### Minor Changes

- [#34](https://github.com/tencildev/tencil/pull/34) [`c1adb1f`](https://github.com/tencildev/tencil/commit/c1adb1f1f74821a0110c623f72177b104e3378fb) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - See what the agent is doing while a pin works. The thread shows a live clock, Stop and the
  newest tool calls ("Reading app.tsx", "Ran pnpm test") as they happen; once the turn is done
  they fold into one line, such as "Read 3 files, edited 2 files · 13s", that opens the full
  list. Hover a working pin to see the same activity without opening it. Claude Code and T3 Code
  report their tool calls. `ThreadStep` gains an optional `kind` (`read`, `search`, `edit`,
  `command`, `web`, `agent` or `tool`) for its icon, and `FakeT3Server` takes `tools`: tool calls
  each V2 turn makes before it replies.

## 0.15.2

### Patch Changes

- [#59](https://github.com/tencildev/tencil/pull/59) [`5da1513`](https://github.com/tencildev/tencil/commit/5da1513e11e40aef7f95ba88d3cd03d163876754) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Using Tencil no longer closes an open combobox on the page, like a Base UI or shadcn searchable select. You can click the toolbar, comment on an option and type while it stays open.

## 0.15.1

### Patch Changes

- [#57](https://github.com/tencildev/tencil/pull/57) [`1e760c3`](https://github.com/tencildev/tencil/commit/1e760c3ebb19f73892f4a3a824ff2bed3946ebcd) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Comment on disabled buttons and form fields: browsers send them no click, so comment mode now picks them when the pointer is released.

## 0.15.0

### Minor Changes

- [#53](https://github.com/tencildev/tencil/pull/53) [`7aba640`](https://github.com/tencildev/tencil/commit/7aba64024b3beff767097e2ec9a4c241f2456672) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Drag the composer or a thread by its header to move it off the part of the page you're commenting on. It stays there until it closes; double-click the header to put it back beside its pin.

### Patch Changes

- [#52](https://github.com/tencildev/tencil/pull/52) [`0c08d4e`](https://github.com/tencildev/tencil/commit/0c08d4e76dc714ed92ee24d1aa3ba0f0026f141d) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - You can type in the composer while a native modal `<dialog>` or a React Native Web `Modal` is open on the page. A modal dialog made everything outside it unusable, Tencil included, so Tencil now moves into the open dialog and back out when it closes. React Native Web's `Modal` pulled focus out of the composer as soon as it got it.

## 0.14.2

### Patch Changes

- [#50](https://github.com/tencildev/tencil/pull/50) [`8ac551d`](https://github.com/tencildev/tencil/commit/8ac551d42be5488a7c6b0b9b3f4e1d4e947e5d1f) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Find your own T3 Code before trying port 3773. Unless a URL is set or you paired with T3 Code on another machine, Tencil reads where your T3 Code runs from `~/.t3/userdata/server-runtime.json` (or `$T3CODE_HOME`). On a shared machine, port 3773 can be someone else's T3 Code, and your own can move to another port after a restart. The background service now also gets `T3CODE_HOME`.

## 0.14.1

### Patch Changes

- [#47](https://github.com/tencildev/tencil/pull/47) [`1c3e072`](https://github.com/tencildev/tencil/commit/1c3e0724b3fb01fc179d7e32f2cee461db32bdbe) Thanks [@frans-slabbekoorn](https://github.com/frans-slabbekoorn)! - Using Tencil no longer closes an open modal or sheet on the page. Clicking the toolbar, typing a comment, pressing Escape and scrolling Tencil's panels now work while a dialog is open.

- [#42](https://github.com/tencildev/tencil/pull/42) [`836d269`](https://github.com/tencildev/tencil/commit/836d26963fe23f9e24e13e874de00f0ef3586517) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Fix flickering in the offline hint while the overlay retries and clarify that the overlay reconnects on its own after you start Tencil. It now reconnects as soon as you come back to the page, retries the daemon at least every 2 seconds, and the hint has a Retry button.

## 0.14.0

### Minor Changes

- [#38](https://github.com/tencildev/tencil/pull/38) [`debe511`](https://github.com/tencildev/tencil/commit/debe511e7935d977843f5237a7a0fd8853d0abe9) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Settings has a new Instructions page: text that goes with every new pin, such as "run the /frontend-design skill first" or "we use Tailwind v4, never inline styles". Write it once for all your projects (saved on this computer) or for one project (saved with its pins). Both go to the agent with the element details, global first.

## 0.13.0

### Minor Changes

- [#12](https://github.com/tencildev/tencil/pull/12) [`20d2601`](https://github.com/tencildev/tencil/commit/20d2601ffb55570e59b8b5e157ac37808c021420) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Allow a site that isn't on localhost from the overlay. When the daemon refuses a page, the overlay says so and offers Allow, which opens a confirmation page served by the daemon itself. Allowed sites are saved in `allowed-origins.json` in Tencil's data folder, next to the ones passed with `--allow-origin`. The protocol adds the `origin.blocked` server message for it.

### Patch Changes

- [#36](https://github.com/tencildev/tencil/pull/36) [`1909cae`](https://github.com/tencildev/tencil/commit/1909cae427e48bb2ca9b22e124baa245b3f8c65b) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Codex no longer closes for being idle while Tencil is still starting a thread or waiting on an answer from it. `FakeCodexAppServer` gets `answerDelayMs` to answer slowly, like a busy machine.

- [#35](https://github.com/tencildev/tencil/pull/35) [`4582302`](https://github.com/tencildev/tencil/commit/45823029e43955dbea7b1a860891ba04b657e97f) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - "What's new" in Settings → About now opens that release's page on tencil.dev/changelog, and the Changelog link opens the changelog there instead of the CHANGELOG.md on GitHub.

- [#12](https://github.com/tencildev/tencil/pull/12) [`fe1e09f`](https://github.com/tencildev/tencil/commit/fe1e09f8aab369619eb3fcd793544bbd05a387ba) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - The overlay's status card shows the current Tencil mark, as on tencil.dev.

## 0.12.0

### Minor Changes

- [#29](https://github.com/tencildev/tencil/pull/29) [`9c57a48`](https://github.com/tencildev/tencil/commit/9c57a48a5407964074988bf955346f99a09714c6) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Resolve every done pin at once. The inbox shows "Resolve N done" when pins in the list have
  finished; it leaves pins that are still working, need input or failed open.

### Patch Changes

- [#33](https://github.com/tencildev/tencil/pull/33) [`c814b1f`](https://github.com/tencildev/tencil/commit/c814b1f56da5e864e66d04fe32622caf15031212) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Shortcuts keep working after you record a new one. Closing settings right after recording could
  leave the overlay's shortcuts switched off.

## 0.11.0

### Minor Changes

- [#24](https://github.com/tencildev/tencil/pull/24) [`5989fc4`](https://github.com/tencildev/tencil/commit/5989fc4058f6b339d31dfd2a9b5c0998af2439b8) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Send pins to Codex directly, next to T3 Code, Claude Code and Ensemble. The daemon runs
  `codex app-server` under your own Codex install and login, the CLI or the desktop app's
  copy, and each pin is a Codex thread you can continue with `codex resume <id>`. Pick it
  with `--provider codex` or in a project's settings; `--model`, the model picker and
  `--runtime-mode` all apply. `@tencildev/testing` gains `FakeCodexAppServer`.

## 0.10.0

### Minor Changes

- [#21](https://github.com/tencildev/tencil/pull/21) [`09e4b03`](https://github.com/tencildev/tencil/commit/09e4b0371655f512d6c515d5ea774698f4e272f9) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Settings open in a dialog with pages, grouped by where each setting is
  saved: the project's (Agent, Tools), yours (Appearance, Shortcuts, Dock,
  Account) and Tencil's (About, with links to the GitHub repo and a debug
  section to copy into bug reports).
  
  - Settings start on the Project page: the project's name and folder, and
    how Tencil detected it. Change switches the page to another project; the
    pick holds while Tencil detects the same project on that address, so a
    reused port still goes to the right one.
  
  - Tencil is dark by default now. Appearance switches it to light, or to
    follow the system.
  - The theme and shortcuts are saved by the daemon (`preferences.json`), so
    they're the same in every project and browser on the machine.
  - A new Dock setting hides Tencil on a site altogether: no toolbar, pins
    or panels. Press Alt+T (⌥T on a Mac) to bring it back or hide it again.
  - Shortcuts can be changed on the Shortcuts page: click one and press the
    new keys. Comment, Ruler, Measure (the held key), Hide pins (new, off by
    default) and Hide the dock. Tooltips and hints show the keys you picked.

## 0.9.0

### Minor Changes

- [#14](https://github.com/tencildev/tencil/pull/14) [`8491e40`](https://github.com/tencildev/tencil/commit/8491e4036f2fe7020d26d00df7b0a59b66630c99) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Add Ensemble as an agent provider through its public local API. Keep the Ensemble
  app running and allow Tencil once when pairing. Pages map to Ensemble threads by
  dev server port, including forwarded ports; each pin creates a separate chat on
  the same checkout. Pages served from an Ensemble project's own folder start a new
  thread per pin, archived when the pin is resolved and reopened with it. Stream messages and tool steps over a shared, resumable feed.

### Patch Changes

- [#15](https://github.com/tencildev/tencil/pull/15) [`f3b0a31`](https://github.com/tencildev/tencil/commit/f3b0a31482ab9be4ed4698b9057796851572a517) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Send a page to the project actually running on its port. A folder picked
  for an address no longer wins over the dev server found there now, so a
  second Vite app on port 5173 stops going to the first one's folder. On
  Windows the port lookup now sees dev servers listening on IPv6 (`[::1]`),
  which Vite does for `localhost`.

## 0.8.0

### Minor Changes

- [#10](https://github.com/tencildev/tencil/pull/10) [`ddddde6`](https://github.com/tencildev/tencil/commit/ddddde6bfdafce967480ae3d81201c2e2f8cf68b) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - The daemon looks for a new Tencil on start and about once a day, and the overlay's settings show the running version. When a newer one is out, they say so (with a dot on the settings button) and offer **Update**: the daemon installs it into its runtime copy, waits for running threads to finish and restarts on it, through the login service or in the background. If the new version doesn't start, the old one keeps running and the overlay shows why, with `npx tencil@latest setup` to copy. `TENCIL_NO_UPDATE_CHECK=1` (and CI) turns the checks off.

### Patch Changes

- [#8](https://github.com/tencildev/tencil/pull/8) [`faf871b`](https://github.com/tencildev/tencil/commit/faf871b4207d633bef02eb912e41d70ceb038f7f) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Find the project of a dev server running in Docker. When a page's port is published by Docker (Docker Desktop, docker-proxy, OrbStack, Colima, Podman), the daemon asks Docker for the compose project's folder instead of showing the project picker.

- [#9](https://github.com/tencildev/tencil/pull/9) [`ca2b067`](https://github.com/tencildev/tencil/commit/ca2b067663d4ca552fd24d8bf48fbf5f41b29500) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Find a page's project from the repository the Vite plugin or `withTencil` runs in, so pages served by something other than a Node process in the project (Laravel on Sail or Herd, a backend behind a proxy) no longer ask "Which project is this page?". The loader passes the git root (`tencil.js?root=…`), the overlay sends it with `hello` (`root`), and the daemon uses it when it holds a `.git` folder or file, after the address's remembered choice and before the port lookup. In Next.js this needs `withTencil` in `next.config`. The plain `<script>` tag keeps the port lookup.

## 0.7.0

### Minor Changes

- [#6](https://github.com/tencildev/tencil/pull/6) [`25749e6`](https://github.com/tencildev/tencil/commit/25749e6d21588ab8a149525e2b957701f1a7c5a6) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Measure spacing in the overlay. While picking, the hovered element shows its padding, margin and flex or grid gap with their values (and the Tailwind class that sets them). Hold Alt to see the distances to its parent, or, with a comment open, to any other element; Alt-click to send those distances with the comment. With the ruler on, it also works outside comment mode: hold Alt (Option on a Mac) anywhere to measure, Alt-click to select an element to measure from, and press C to comment on it with that spacing. The ruler button in the toolbar, or `R`, turns this on (it starts off), and the project setting `ruler` (on by default) hides it altogether. Pins now carry the element's box model (`ElementContext.box`) and any measured spacing (`ElementContext.spacing`), and the bridge puts both in the prompt.

## 0.6.1

### Patch Changes

- [#4](https://github.com/tencildev/tencil/pull/4) [`efe0d88`](https://github.com/tencildev/tencil/commit/efe0d8857d4216ee01540e8894945d1b51ecbf55) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - A new pin blooms out of the element you clicked. A resolved pin turns into a check and dissolves instead of disappearing at once.

- [#2](https://github.com/tencildev/tencil/pull/2) [`a722845`](https://github.com/tencildev/tencil/commit/a7228451433dc41a63eb0eaffa458e3e3950db71) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - T3 Code 0.1.0: pins show "Waiting for approval" only while T3 Code is actually waiting on you (it used to flash after every reply and miss real approvals), and "Waiting for your answer" when the agent asks a question.

- [#4](https://github.com/tencildev/tencil/pull/4) [`dc03ecf`](https://github.com/tencildev/tencil/commit/dc03ecf99a4dffc826d42d822d5f519334944bf2) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - A working pin now looks like the Tencil logo, with a light travelling round its edge instead of a spinning ring.

## 0.6.0

### Minor Changes

- [#13](https://github.com/tencildev/tencil/pull/13) [`1f74444`](https://github.com/tencildev/tencil/commit/1f74444271778a5f232086611fd464b45cdb0b6c) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Tencil Cloud preview builds tag each element with the file, line and component it comes from (`data-tencil-src`, `data-tencil-component`), so a pin on a preview tells the agent where the code is, as in development. The Vite plugin does it by itself; for Next.js wrap the config in `withTencil()` from `tencil/next` (`tencil init --cloud` does it for you). Builds without `TENCIL_CLOUD` are unchanged.

- [#17](https://github.com/tencildev/tencil/pull/17) [`5050616`](https://github.com/tencildev/tencil/commit/5050616e04f1b78b7f441b460fccc5fb5ca8c32b) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Click "Working…" on a Tencil Cloud pin to see what the run is doing: starting the sandbox, cloning, installing, each file the agent reads or edits, committing and pushing. When the run is done, the steps stay behind a "steps" toggle with how long it took.

## 0.5.0

### Minor Changes

- [#12](https://github.com/tencildev/tencil/pull/12) [`9fd363b`](https://github.com/tencildev/tencil/commit/9fd363b069415c8c0b2e04477296b66e3e0b3d26) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Preview builds can load the overlay from Tencil Cloud. Set `TENCIL_CLOUD` to a project key in your host's preview environment and the Vite plugin and `<Tencil />` load the overlay from Tencil Cloud, with the repository, branch and commit the host reports (Vercel, Netlify, Cloudflare Pages, GitHub Actions). Production deployments never load it, and builds without `TENCIL_CLOUD` are unchanged. `tencil init --cloud` sets a project up for it without starting a daemon.

## 0.4.0

### Minor Changes

- [`9fda77b`](https://github.com/tencildev/tencil/commit/9fda77b7f2e8ddb6af29fad543e0acf4aa6f4d28) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Batch comments: use the new batch toggle in the comment box to queue comments instead of sending each one right away, then send them all with Send in the toolbar. Batch mode is on by default and can be turned off per project in the settings, which removes the toggle. They go to the agent as one thread, numbered like their pins, and every pin in the batch opens that conversation. Queued comments survive a reload and can be rewritten or deleted before sending. The settings now open from the toolbar, next to it wherever it's docked.

- [`93ee277`](https://github.com/tencildev/tencil/commit/93ee277a2cf347a538d0be5ad66b6a3809798180) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Drag a pin to move it: it re-anchors to the element you drop it on. Threads now open at their latest message and follow the agent's answer as it streams, unless you scroll up to read. Pins also follow the page when it scrolls.

- [`9fda77b`](https://github.com/tencildev/tencil/commit/9fda77b7f2e8ddb6af29fad543e0acf4aa6f4d28) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Pick the agent and model a new pin runs on, right in the comment box; the choice is saved per project. Without a pick, T3 Code pins now follow T3 Code's own default model (per project, then for all projects), else the model of your latest thread in that project, instead of always starting on Codex.

- [`9fda77b`](https://github.com/tencildev/tencil/commit/9fda77b7f2e8ddb6af29fad543e0acf4aa6f4d28) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Hover (or focus) the toolbar's status dot to see how Tencil is connected: the daemon and its address, the page's project, and the agent with its state.

### Patch Changes

- Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Tencil is now licensed under the Apache License 2.0 instead of MIT.

- [`9fda77b`](https://github.com/tencildev/tencil/commit/9fda77b7f2e8ddb6af29fad543e0acf4aa6f4d28) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - The toolbar stands beside Next.js's dev tools button when both are in the same corner, instead of sitting under it. Dragging the toolbar is reliable again: it no longer gets dropped halfway when it starts over a link or image (the browser took over to drag that instead), its landing isn't cut short, and grabbing it mid-landing no longer makes it jump.

## 0.3.2

### Patch Changes

- Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - An older Tencil (npx reuses what it cached for `npx tencil`) no longer replaces a newer daemon or login service; it says to use `npx tencil@latest`. Setup, start and `npx tencil` mention when a newer version is out, and setup says whether the project you run it in already loads Tencil.

## 0.3.1

### Patch Changes

- Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - The login service now starts the daemon with your shell's PATH (so it finds nvm's npm and npx to pair and to install Claude Code support) and with your XDG_CONFIG_HOME, if set. Setup pairs before it starts the daemon, a daemon whose own pairing failed picks up a pairing made later, and pairing works when Tencil runs under `npx --package`.

## 0.3.0

### Minor Changes

- Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - `npx tencil` on its own now does everything: it sets up the machine the first time (asking whether to start at login), then adds Tencil to the project in the current folder, or lists the apps it finds in a monorepo root. `init` no longer reinstalls `tencil` when the project already depends on it. Login services on a port other than 4747 get their own name and runtime copy, so they never replace the default one, and `service uninstall` removes that copy.

- [#5](https://github.com/tencildev/tencil/pull/5) Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - Pins can go to Claude Code instead of T3 Code. Setup works out which one you have and only asks when it finds both (or neither); `--provider` answers up front. Each project can switch agents in a new settings dialog (the gear on the toolbar), which is also offered when the current agent isn't running; the choice is saved per project, and pins already made keep their agent. The project picker lists projects from both agents. The daemon runs Claude Code itself through the Claude Agent SDK, under your Claude Code login, in the project's repository root. Each pin is a Claude Code session, and the inbox lists the project's sessions. The SDK is installed into Tencil's config folder the first time it's needed. `--runtime-mode` maps to Claude Code's permission modes, and `--model` takes a plain model name. The overlay only offers **Pair** for providers that support it.

- Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - First release as Tencil: `npx tencil`, `tencil/react` (`<Tencil />`), `tencil/vite` and tencil.dev.

### Patch Changes

- Thanks [@Willem-Jaap](https://github.com/Willem-Jaap)! - The "Which project is this page?" picker has a search field (Enter picks the first match), and resolving a thread closes its panel.
