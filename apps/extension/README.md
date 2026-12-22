# Tencil for Chrome

Loads the Tencil overlay into a running app without adding the script tag or a
framework integration. Click the toolbar button on a page and Tencil is on; click
again to turn it off.

With a daemon on this machine (`tencil start`) the overlay talks to it, as it always
did. Without one, the extension reaches [Tencil Cloud](https://cloud.tencil.dev): you
sign in, say once which repository and branch the site is built from, and changes
are made using pull requests. There the click on the toolbar button opens a popup under
it: signing in, the link, your account, and "Turn off Tencil for this site". With a daemon you have both: the comment box has a switch, "This
computer" or "Tencil Cloud", so one comment changes the files on your machine and the
next one is made using a pull request.

## Try it

```sh
pnpm --filter @tencildev/extension... build
tencil start
```

Then `chrome://extensions` → Developer mode → Load unpacked → `apps/extension/dist`.

## How it works

- The click adds `<script src="http://localhost:4747/tencil.js">` to the page, in its
  main world (`src/page.ts`), so the overlay is the daemon's own version and can read
  React's fibers for component names and source locations.
- If the page's CSP blocks that tag, it injects the overlay bundled into the extension
  instead (`overlay.js`), which the CSP doesn't apply to.
- On local dev servers (`localhost`, `127.0.0.1`, `*.localhost`) the site is
  remembered and Tencil loads again on every reload. Other sites get it for the
  current page only.
- The badge shows `ON`, or `!` when the daemon isn't running. A click on `!` tries again:
  only a click while Tencil is on turns it off and forgets the site.

With a daemon, Tencil Cloud is a switch away:

- Before the daemon's script, the click puts the relay (`relay.js`, see below) on the
  page too, in the extension's own world, and tells the page it is there
  (`window.__TENCIL_CLOUD__`). The overlay stays the daemon's, with its socket to the
  daemon: the relay is the second place a comment can go. Not on plain `http` pages that
  aren't on this computer, where Tencil Cloud never works, and not on a page that has
  Tencil already.
- Nothing goes to Tencil Cloud by that. The relay opens no socket, and the service worker
  asks Tencil Cloud nothing, until the overlay asks for the socket: when you pick "Tencil
  Cloud" in the comment box, or on a site you linked from this browser before, where its
  pins show at once.
- The overlay is in the page, so the page could ask for that socket itself. On a site
  that never used Tencil Cloud the relay opens its first socket only right after a click
  or a key press on the page, which it hears itself (`isTrusted`), as your click on the
  switch is. That is a low hurdle, not a wall: a script can't press for you, but it can
  wait for your next press and ask behind it. Tencil Cloud then hears of the site, and of
  the page's address once you are signed in. Nothing is linked by it, and nothing runs.
- The badge stays the daemon's `ON`, and a click on it turns Tencil off, also while
  Tencil Cloud waits for you: the overlay says what is waiting, and its "Open" brings up
  the popup (once in 5 seconds at most, as below). Signing in, linking and signing out
  are that popup's, as without a daemon. Once it is open, nothing waits under the
  toolbar button anymore: the next click there is the daemon's again.
- A linked site that isn't on this computer is remembered as Tencil Cloud's, as without a
  daemon. Its page loads get both while a daemon runs, and Tencil Cloud alone while none
  does. It is never the daemon's site too: those wait for the daemon on every load. A
  site on this computer stays the daemon's, and the extension only keeps that it was
  linked, so the overlay asks for Tencil Cloud's socket by itself there.
- The switch is the overlay's, and the overlay is the daemon's own version. The overlay
  says on the page that it offers the switch, and the extension reads that back. Under a
  daemon from before the switch the relay is turned off again: the page is the daemon's
  alone, as before. A site remembered for Tencil Cloud would lose Tencil Cloud that way,
  so there the daemon's overlay comes off and Tencil Cloud goes in alone, as before the
  switch; the daemon takes the page only while Tencil Cloud can't.
- On a site remembered for Tencil Cloud the switch starts on "Tencil Cloud" until you
  move it: the daemon may not even know that site. Everywhere else it starts on "This
  computer", and stays where you left it.
- A site with Tencil built in loads the daemon's overlay itself, before any click. The
  click then loads no overlay: only the relay goes in, and the page is told (a
  `tencil:cloud` event on the window next to the mark), so the overlay that is there puts
  Tencil Cloud in its switch. The next click takes the relay and the mark away again and
  leaves that overlay where it is. An overlay that does not answer the mark (an older
  daemon's, or a preview built for Tencil Cloud) is left alone, as before. A new mark
  beside a switch that is there means a new relay, as after the extension was updated
  under the page: the overlay starts over with it.

Without a daemon (`src/cloud.ts`, `src/relay.ts`, `src/setup.ts`, `src/setup-view.ts`,
`src/auth.ts`):

- The click asks Tencil Cloud whether it takes the extension (`GET /api/extension`). Only
  then does cloud mode start; otherwise the badge shows `!`, as it did before. The answer
  is used only when its sign-in addresses are on the Tencil Cloud this build was made for
  and every address in it is `https` (or `http` on this computer).
- The sign-in in the popup offers the other way too: "Use this computer instead". With
  no daemon the popup says how to start one (`npx tencil setup`, in any folder) and
  Tencil Cloud stays on. Once one runs, "Try again" takes Tencil Cloud's overlay off and
  loads the page as a click with a daemon does: the daemon's overlay, with Tencil Cloud
  in the comment box's switch. What is remembered about the site stays as it was. The
  popup that came up beside a daemon does not offer it: that page is on this computer
  already.
- On a site on this computer, anything but a yes from Tencil Cloud (switched off, out of
  reach, a newer protocol) is as it was before there was a cloud: the badge says to start
  the daemon, and the site is remembered, so it loads once the daemon runs.
- A page that has Tencil already (a preview built for Tencil Cloud brings its own overlay)
  is left alone: nothing is loaded into it, and the badge shows `!`, as it did before.
  With a daemon the badge shows `ON` there, as before, and the overlay of a site with
  Tencil built in gets Tencil Cloud in its switch (see above). Either way a click never
  takes the page's own overlay off.
- "Missing a repository? Add it on GitHub" opens GitHub in a tab, which the extension
  keeps for that site's tab. When that tab is back on Tencil Cloud (`/github/callback` or
  `/github/installed`, read from the tab's address, never from the page), the relay asks
  for the repositories again, up to three times a few seconds apart. A list that differs
  from the one before brings you back by itself: the site's tab comes to the front, the
  popup opens on the new list, and the tab GitHub was in closes while it is still on that
  page. With nothing new you stay where you are, and "Refresh" in the popup still works.
  Nothing comes to the front once you are in a third tab, another window or another app.
- Cloud mode works on `https` pages and on sites on this computer (`localhost`,
  `127.0.0.1`, `*.localhost`, `[::1]`). On any other `http` page whoever sits on the network
  could be the page, so it shows `!`, as without Tencil Cloud.
- The overlay is the one bundled into the extension (`overlay.js`), because the Web Store
  allows no code from elsewhere. Next to it runs the relay (`relay.js`), a content script
  in the extension's own world of the page. The overlay has no socket of its own: it
  passes its messages to the relay over `postMessage`.
- The relay holds the socket to Tencil Cloud, so the page's `connect-src` doesn't apply to
  it. It says `hello` itself, with the token, and before you signed in only with the site,
  not the page's full address. It draws nothing in the page.
- Signing in, picking the repository and the branch, and signing out happen in the popup
  under the toolbar button (`setup.html`): a page of the extension's own, outside the tab,
  which a page can neither read, cover nor click. It names the site it is for, as the
  browser gave it, and asks once more before it links: "Link {site} to {repository} on
  {branch}?". It closes when setup is done, with its tab, when the tab goes to another
  page (a single-page app that only changes its address stays the same page), and, as
  every popup does, when you click anywhere else.
- While Tencil Cloud is on without a daemon, the popup waits under the toolbar button
  (`chrome.action.setPopup`, per tab), so a click opens it and never turns Tencil off by
  itself. On a linked site it shows what the site is linked to and who is signed in, with
  "Change", "Sign out" and "Turn off Tencil for this site". Everywhere else (Tencil off,
  a daemon's page, a badge with `!`) the button has no popup and the click does what it
  always did.
- The popup opens by itself after the click that turned Tencil Cloud on, and again after
  a sign-in, whose window took the focus and closed it (`chrome.action.openPopup`, in
  Chrome 127 and later, and only in the tab in front of the window that has the focus;
  anywhere else it waits for your click). A site that needs setup after a reload shows
  `...` on the badge and waits for a click. The overlay's own buttons ("Open", "Change",
  "Sign out…") live in the page, so the page could press them: they open that one popup,
  once in 5 seconds at most.
- The popup tells the service worker that it is open over a port, which is how the
  service worker hears that you closed it. A service worker Chrome stopped meanwhile is
  woken by the popup, which connects again and asks what it missed.
- What the page hears until the site is linked: that setup is going on. Not which step, not
  your repositories or branches, not what Tencil Cloud refused.
- What a page may send is a short list. It can't pick a repository or a branch, sign you
  out, or leave instructions for later runs (`context` and `globalContext` are taken out
  of `settings.update`). It can't pick a machine either: Tencil Cloud runs on machines of
  its own, so `provider.machines` and `machine.select` stay in the relay, the list of
  machines never comes down, and `otherMachines` is taken out of `settings.update`. The
  overlay shows no machine picker and no "Other machines" switch there. A comment, or a
  second try of one (`thread.create`, `thread.reply`, `thread.retry`, `drafts.send`), only
  goes out after a click or a key press on the page: right after one, as Chrome tells it
  (`navigator.userActivation`, about 5 seconds), or within 30 seconds of a press the relay
  heard itself (`pointerdown` and `keydown` with `isTrusted`, which a script can't make
  up), and then one comment per press. The longer wait is there because the overlay renders
  its screenshot between your press on Send and the comment, which on a heavy page takes
  longer than Chrome remembers the click.
  That is a low hurdle, not a wall: a script on the page can't press for you, but it can
  wait for your next click or key press, anywhere on the page, and send a comment of its
  own behind it. A script on a linked page can use the agent as you can, so link only
  sites whose scripts you trust.
- Nothing a page sends goes out before the relay's own `hello`. The relay replaces its
  socket without a word to the overlay when a token ran out, so a comment can come while no
  socket serves the page: it is not kept for later, and the overlay says "Tencil Cloud
  wasn't connected just now, so this comment was not sent. Send it again."
- Screenshots the agent took show in the thread. The overlay asks for each one
  (`image.get`), without a click: looking at an image starts nothing. The relay passes the
  question on only for an image Tencil Cloud named in a thread it sent this page, and the
  answer only when it is a picture (PNG, JPEG, WebP or GIF, as a data URL). Anything else
  shows as "Image not available". A Tencil Cloud from before images names none, so it is
  never asked.
- Turning Tencil off is the extension's: the toolbar button on a daemon's page, and
  "Turn off Tencil for this site" in the popup. The service worker keeps what is on per tab
  (`chrome.storage.session`) and tells the relay itself, so a page can't keep it on. It
  takes the overlay off first and hands the access to a remembered site back last. An
  overlay it can't take off anymore hears from the relay that its connection closed.
- The service worker signs in with `chrome.identity.launchWebAuthFlow` (OAuth with PKCE)
  and keeps the tokens in `chrome.storage.local`, which it closes to content scripts
  (`setAccessLevel`). It refreshes the access token before it runs out, and at once when
  Tencil Cloud refuses it. Tokens are thrown away only when Tencil Cloud says the refresh
  token is spent (`invalid_grant`, `invalid_client`); a rate limit or an outage keeps you
  signed in.
- Signing out in the popup forgets the tokens in this browser, and every tab Tencil Cloud
  is on in drops its connection and asks to sign in again. Then it asks Tencil Cloud to end
  them there too (`revokeUrl` from `/api/extension`, only on Tencil Cloud's own origin),
  without waiting for the answer. When that can't be reached, or an older Tencil Cloud has
  no `revokeUrl`, they run out there by themselves, or "Sign out of the extension" in Tencil
  Cloud's settings ends them. Tokens a sign-in or refresh brings in after a sign out are
  ended the same way.
- A linked site that isn't on this computer is remembered once Chrome lets the extension
  into it by itself: Chrome offers "Allow" in its extensions menu. Sites on this computer
  are the daemon's: one linked from this browser loads the daemon while one runs, and
  Tencil Cloud on every page load while none does.
- The badge is a blue `ON` in cloud mode, a blue `...` while Tencil Cloud waits for you,
  and `!` when Tencil Cloud can't be reached or needs a newer extension (on a deployed
  site: on this computer `!` always says to start the daemon). A click on `!` asks again.
- The popup needs no permission. Tencil Cloud as a whole does. Against the published extension (`activeTab`, `scripting`,
  `storage`, and the sites on this computer) the manifest adds:
  - `identity`, for the sign-in window (`chrome.identity.launchWebAuthFlow`). Chrome shows
    no warning for it.
  - `https://cloud.tencil.dev/*` in `host_permissions`, so the service worker can ask
    Tencil Cloud whether it takes the extension and get tokens there. It is a new site the
    extension can reach, so on the update Chrome turns the extension off for everyone who
    has it, until they accept the new access.
  - `https://*/*` in `optional_host_permissions`. Nothing comes with it at install or on
    the update: Chrome asks per site, when you allow a linked site in its extensions menu,
    and the access goes back when you turn Tencil off there. Never `http` sites.
- The icons in `public/` are `icon.svg` (the Tencil mark, as on tencil.dev) rendered at 16, 32, 48
  and 128 px (the 128 one with the store's 16 px border).

Limits: a strict `connect-src` CSP still blocks the overlay's connection to the
daemon (not the relay's to Tencil Cloud). Sites that aren't on localhost need
`tencil start --allow-origin <origin>`, and the overlay asks which project they belong
to. While a daemon runs, a click uses it, with Tencil Cloud in the comment box's switch: a
site remembered for Tencil Cloud is the daemon's page too then, and no longer Tencil
Cloud's alone. A daemon whose overlay is from before the switch shows none: a site
remembered for Tencil Cloud then gets Tencil Cloud alone, as before the switch, and any
other site the daemon alone. Update the daemon to have both.

## A Tencil Cloud of your own

Two build-time settings, for developers of Tencil Cloud:

| Variable | Default | What it does |
| --- | --- | --- |
| `TENCIL_CLOUD_URL` | `https://cloud.tencil.dev` | The Tencil Cloud this build talks to. A host that isn't on this computer is added to the manifest's `host_permissions`. |
| `TENCIL_EXTENSION_KEY` | unset | Written to the manifest as `key`, so an unpacked build gets the store's ID and with it the store build's sign-in redirect. Never set it for the store build. |

```sh
TENCIL_CLOUD_URL=http://localhost:8000 pnpm --filter @tencildev/extension... build
```

Load `apps/extension/dist` unpacked. Tencil Cloud has to know where to send the sign-in
back to, and that differs per build: open `chrome://extensions` → Tencil → "service worker"
and the console shows it ("Tencil Cloud signs in through
`https://<extension id>.chromiumapp.org/`"). Tokens of another Tencil Cloud count as signed
out.

## Tests

`pnpm test` covers the relay, the sign-in and the service worker with a fake `chrome`.
`pnpm --filter @tencildev/extension test:e2e` (after `pnpm build`) loads the built
extension into a real Chromium, against a fake Tencil Cloud (`e2e/fake-cloud.ts`), on a
page with `connect-src 'none'`. It also plays a hostile page: one that asks for the popup in
a stream, tries to sign you out, and listens for your repositories. Playwright has no page
for Chrome's own popup, so most tests wait until Chrome has opened it and then drive the
same page in a window of its own (`popup` in `e2e/browser.ts`); a few drive Chrome's own
over the debugging protocol (`RealPopup`), and save pictures of it in `test-results`. It builds its own copy
for that, in `node_modules/.cache`, with a certificate of its own for an `https` test site
(it needs `openssl`), and hides a daemon that runs on this machine from that browser only.
The tests use ports 47393-47399; `TENCIL_E2E_BASE_PORT` moves them (`e2e/ports.ts`).

## Releasing

The extension has the same version as `tencil` (`scripts/manifest.mjs` sets it in
`dist/manifest.json`), so it's released whenever a version PR is merged. The `extension`
job in `.github/workflows/release.yml` builds it, uploads it to the Chrome Web Store,
submits it for review and tags the commit `extension@<version>`. A version that already
has a tag is skipped. To ship a change that only touches the extension, add a `tencil`
changeset for it.

To build the zip by hand:

```sh
pnpm turbo run build --filter=@tencildev/extension...
pnpm --filter @tencildev/extension zip   # apps/extension/tencil-extension.zip
```

### One-time setup

1. **Create the store item.** The API can only update an item that exists. Upload the zip
   in the [Developer Dashboard](https://chrome.google.com/webstore/devconsole), fill in the
   listing and privacy tab, and submit it. Then tag the version you uploaded so the job
   doesn't send it again: `git tag extension@<version> && git push origin extension@<version>`.
2. **Create a service account.** In a Google Cloud project, enable the Chrome Web Store API
   and create a service account; it needs no roles. In the Developer Dashboard, add its
   email under **Account** (one service account per publisher).
3. **Let this workflow act as it**, without a key, through Workload Identity Federation:

   ```sh
   gcloud iam workload-identity-pools create github --location=global
   gcloud iam workload-identity-pools providers create-oidc tencil \
     --location=global --workload-identity-pool=github \
     --issuer-uri=https://token.actions.githubusercontent.com \
     --attribute-mapping=google.subject=assertion.sub,attribute.repository=assertion.repository \
     --attribute-condition="assertion.repository == 'tencildev/tencil'"
   gcloud iam service-accounts add-iam-policy-binding <service-account-email> \
     --role=roles/iam.workloadIdentityUser \
     --member="principalSet://iam.googleapis.com/projects/<project-number>/locations/global/workloadIdentityPools/github/attribute.repository/tencildev/tencil"
   gcloud iam service-accounts add-iam-policy-binding <service-account-email> \
     --role=roles/iam.serviceAccountTokenCreator \
     --member="principalSet://iam.googleapis.com/projects/<project-number>/locations/global/workloadIdentityPools/github/attribute.repository/tencildev/tencil"
   ```

4. **Set the repository variables** (Settings → Secrets and variables → Actions → Variables).
   None of them are secret:

   | Variable | Value |
   | --- | --- |
   | `CHROME_WEBSTORE_PUBLISHER_ID` | Developer Dashboard → Publisher → Settings |
   | `CHROME_WEBSTORE_EXTENSION_ID` | The item's ID, on its Package tab |
   | `CHROME_WEBSTORE_SERVICE_ACCOUNT` | The service account's email |
   | `GCP_WORKLOAD_IDENTITY_PROVIDER` | `projects/<project-number>/locations/global/workloadIdentityPools/github/providers/tencil` |
   | `EXTENSION_RELEASE_ENABLED` | `true` |

If an upload went through but submitting it failed, submit it from the dashboard and tag
the version by hand: the store won't take the same version twice.
