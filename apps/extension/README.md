# Tencil for Chrome

Loads the Tencil overlay into a running app without adding the script tag or a
framework integration. Click the toolbar button on a page and Tencil is on; click
again to turn it off.

With a daemon on this machine (`tencil start`) the overlay talks to it, as it always
did. Without one, the extension reaches [Tencil Cloud](https://cloud.tencil.dev): you
sign in, say once which repository and branch the site is built from, and changes
arrive as pull requests.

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
- The badge shows `ON`, or `!` when the daemon isn't running.

Without a daemon (`src/cloud.ts`, `src/relay.ts`, `src/panel.ts`, `src/auth.ts`):

- The click asks Tencil Cloud whether it takes the extension (`GET /api/extension`). Only
  then does cloud mode start; otherwise the badge shows `!`, as it did before.
- The overlay is the one bundled into the extension (`overlay.js`), because the Web Store
  allows no code from elsewhere. Next to it runs the relay (`relay.js`), a content script
  in the extension's own world of the page. The overlay has no socket of its own: it
  passes its messages to the relay over `postMessage`.
- The relay holds the socket to Tencil Cloud, so the page's `connect-src` doesn't apply to
  it, and it adds the token to `hello`. It passes on only the messages a page may send:
  a page can't pick a repository or a branch.
- Signing in and picking the repository and branch happen in the relay's panel, in a
  closed shadow root, and only on clicks the browser vouches for (`isTrusted`). The page
  never sees the token, nor the repositories and branches you didn't pick: their names are
  drawn by CSS and can't be selected, because a page can search and select text even inside
  a closed shadow root. It can still cover or remove the panel, and a script that was
  already listening on the page when you turned Tencil on can read the keys you type in the
  panel's search box.
- The service worker signs in with `chrome.identity.launchWebAuthFlow` (OAuth with PKCE)
  and keeps the tokens in `chrome.storage.local`. It refreshes the access token before it
  runs out. "Sign out" in the overlay's settings forgets them.
- A linked site that isn't on this computer is remembered once Chrome lets the extension
  into it by itself: Chrome offers "Allow" in its extensions menu. Sites on this computer
  are the daemon's and open in Tencil Cloud for the current page only.
- The badge is a blue `ON` in cloud mode, and `!` when Tencil Cloud can't be reached or
  needs a newer extension.
- The icons in `public/` are `icon.svg` (the Tencil mark, as on tencil.dev) rendered at 16, 32, 48
  and 128 px (the 128 one with the store's 16 px border).

Limits: a strict `connect-src` CSP still blocks the overlay's connection to the
daemon (not the relay's to Tencil Cloud). Sites that aren't on localhost need
`tencil start --allow-origin <origin>`, and the overlay asks which project they belong
to. While a daemon runs, a click always uses it: stop it to try Tencil Cloud.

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
page with `connect-src 'none'`. It builds its own copy for that, in `node_modules/.cache`,
and hides a daemon that runs on this machine from that browser only.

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
