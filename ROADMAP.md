# Roadmap

What is planned, not started. Done work lives in the git history; design in `docs/DESIGN.md`.

## Accounts on Better Auth

**Status:** deferred. The mobile app does not need it: the home-grown sessions (`src/accounts.ts`, `src/auth.ts`, `src/account-api.ts`, `may()` in `src/serve.ts`) also accept an `Authorization: Bearer <token>`, and the app gets its token through a PKCE-style flow on the existing OIDC, GitHub and Google sign-ins (see "Mobile app: Capacitor"). They cover a single owner and the spaces' memberships.

**What it would still bring:** moving sign-in, sessions and memberships to [Better Auth](https://github.com/better-auth/better-auth) (a TypeScript auth library that runs on Bun with `bun:sqlite`) would add passkeys and 2FA, and the `organization` plugin (a space maps to an organization: members, roles, invitations). Its `expo` plugin targets React Native and does not apply to Capacitor. Worth reopening only when passkeys, 2FA or the organization model are wanted.

**Open points:**

- The swap would stay contained to `accounts.ts`, `auth.ts`, `account-api.ts` and `may()`, plus a migration of `.cortex/accounts.db` (users, sessions, memberships, per-space data).
- Better Auth sends invitations by email: it needs a mail sender, and a verified email (never match an invite on an unverified provider email).
- Keep the single-use invite links of the spaces, or replace them with the plugin's invitations.

## Appointments and action items in notes spaces

**When:** after spaces ship. The multi-space home of a notes space (see `design/mockups/spaces.html`, "Accueil Notes") shows an "À venir" block and an "Actions ouvertes" block that nothing feeds yet.

**What:** extract them from the notes, deterministically at export, from what the agent already writes.

- **Appointments:** a dated item stated in a note page (date, time, place, people). The notes schema asks the agent to state appointment dates explicitly; give them a machine-readable form (frontmatter or a fixed Markdown pattern), then export the upcoming ones (next 7 days) for the home.
- **Action items:** an action with an owner and an optional due date, from meeting notes. Same approach: a fixed form in the page, exported as a list, open or done.
- The home blocks read that export; nothing is computed in the browser beyond filtering.

**Open points:**

- Marking an action done: an edit of the page (through the agent, or a small server route that rewrites one line), or a per-user state that does not touch the wiki. A read-only space would refuse the first, not the second.
- Reminders (notifications) stay out of scope: the calendar keeps that role.

## Mobile app: Capacitor

**When:** at the start of the mobile app.

**Decided:** the app is the SvelteKit site packaged with [Capacitor](https://capacitorjs.com/), for Android and iOS. One front end: the site, its offline service worker, its spaces and its i18n are reused as they are; the logic in plain TypeScript (`site/src/lib/*.ts`) stays shared. The site stays on SvelteKit.

**Status:** step 1 (scaffold, Android) is done: Capacitor (`@capacitor/core`, `cli`, `android`, `ios`) as dev dependencies, `capacitor.config.json` (`com.fmatsos.cortex`, web assets from `.cortex/mobile-www`), `bun run mobile:web` (`cortex export` of `CORTEX_ROOT`, the UI fixture by default) and `bun run mobile:sync` (export, then `cap sync`), and the generated `android/` project. Step 2A (the site talks to a configurable instance) is done: `site/src/lib/server-url.ts` (the instance URL kept under `cortex:server`, used only inside the app; every server call goes through `apiUrl`), the `/server/` page (not in the navigation: checks `GET /api/version` and tells when the app or the instance is too old), `GET /api/version` and CORS for the app's origins in `cortex serve` (`src/app-api.ts`). Step 2B (server side of the app's sign-in) is done: the existing sessions also accept `Authorization: Bearer <token>` (the cookie, `SameSite=Lax`, cannot work under the Capacitor origin), the app gets its token through a PKCE-style flow on the usual providers (`GET /api/auth/login/:provider?app_challenge=`, a single-use 60-second code on the fixed `com.fmatsos.cortex://auth` target, `POST /api/auth/app/token`), and the app's origins pass the same-origin check of the writes only with a Bearer (`src/account-api.ts`, `src/app-api.ts`). Step 2C (client side of that flow) is done, untested on a device: `site/src/lib/app-auth.ts` (the token under `cortex:token`, `apiHeaders()` adding `Authorization: Bearer` to every call routed through the instance, whose requests no longer send cookies; `signIn()` opens the login in the system browser through `window.Capacitor.Plugins.Browser` and the `appUrlOpen` listener of `App` swaps the code for the token), `@capacitor/browser` and `@capacitor/app`, and the `com.fmatsos.cortex://auth` intent filter in the Android manifest; a 401 clears the token. The first device run led to two fixes, untested on a device: the site pads its header and bottom bar for the system bars (edge-to-edge Android 15: `SystemBars` in `capacitor.config.json` with `insetsHandling: "css"`, `--safe-top` / `--safe-bottom` in `app.css` falling back to `env()`, the status-bar icons following the chosen theme), and the instance is discoverable in the app (the first launch with no instance opens `/server/` once, an "Instance" entry in the navigation, and after a valid address a "Continue to sign in" button to `/account/`). Remaining: build and run the APK on a device or emulator (needs a JDK and the Android SDK) and check the sign-in end to end, keep the token in secure storage (it sits in the WebView's app-private storage), make the exported site work under the Capacitor origin (service worker and offline spaces, directory URLs and the 404 shell under the bundled server), the iOS project (`bunx cap add ios`, builds on macOS only, with its URL scheme in `Info.plist`), the share sheet plugin, notifications. The read API the app will fetch its data from is available (`GET /api/site/*` of `cortex serve`, over `.cortex/site.db`, with `site` in `GET /api/version`, ETags and gzip: `docs/SITE-API.md`, steps 1a and 1b); the wiki page route reads through `SiteSource` since step 2 of that document (the live API, or a static mirror of it with `cortex export --data static`, the default; `--data api` for `serve`), the other pages of the site, and so of the app, still read the whole JSON files and are converted in the later steps (the list routes, the graph endpoints, `suggest` and `facets`, then the offline sync from `revs`).

**Releases:** mobile releases are decoupled from the web ones: their own tag (`app-v*`), their own workflow (`app-release.yml`, which publishes the signed APK as a GitHub release asset) and their own `versionName` / `versionCode`. The server stays compatible with the last two minor versions of the app, and the app tells the user to update the app or the instance when `GET /api/version` disagrees with its own API version (`APP_API` in the site, `API_VERSION` in `src/app-api.ts`; done in step 2A).

**To build:**

- Secure storage for the app's token (a plugin, instead of the WebView's `localStorage`).
- Offline reading of several spaces (one service worker scope per space today: check how Capacitor serves the bundled site, or sync the spaces' data into the app's storage).
- The system share sheet into a chosen space (Capacitor plugin), replacing the PWA share target.
- Notifications, if appointments and action items land.
- A small native module only where a plugin falls short (Kotlin on Android, Swift on iOS), e.g. a home screen widget for quick capture.

**Rejected:**

- **PWA alone:** too limited for the share sheet and notifications on iOS.
- **React Native / Expo:** a second front end, and a move of the site to React for no gain on the site itself.
- **Flutter:** a second front end in Dart, with nothing of the site or its logic reused.
- **Kotlin native:** Android only, and a second front end; kept only for a native module next to Capacitor if needed.
