# Food Diary

A food diary that runs entirely in the browser and stores every entry in the user's own
**Google Health** account (the successor of the Fitbit Web API). There is no backend and no database.
Meal prep and saved meals add a small database for recipes, and do not copy the diary into it (DR-24, DR-29). Quick
notes wait in it too, until they are logged (DR-59).

This is the MVP, a proof of concept (milestone M0):

1. Sign in with Google and grant Google Health nutrition access (read and write).
2. Log an entry from a small catalogue of local fake foods (written as Open Food Facts records) or from a
   custom food, in g, ml, household measures or portions. Amounts can be typed with their unit, such as `90 g` or `1 cup`. A setting (behind the gear in the header) lets Chrome's on-device model
   read what the app's rules refuse, such as a mistyped unit, and you check the result before it is logged. It also
   suggests a spelling for the food search ("Did you mean cappuccino?"). An experimental
   **Chat** beside the diary, hidden unless "Show the chat" is ticked in the settings, answers questions about your diary
   and proposes logs, changes and deletes, each one shown in full for you to accept or reject (DR-41, DR-50). A button on
   each row opens the chat about that entry. The **Claude** button opens a chat run by Claude Sonnet on the
   connector's Worker instead (DR-69): it reads the diary, searches foods and the web, and logs, changes or deletes
   entries when asked, showing each write as a card (a log can be undone). Chats are kept per Google account, and a
   daily cap limits what it spends. It needs the `CHAT_URL` build variable and the Worker's `ANTHROPIC_API_KEY` secret
   ([`mcp/README.md`](mcp/README.md)).
3. See a day's whole Google Health nutrition diary, whichever app logged each entry, with amounts and
   totals. The week in the header picks a day (each day a small column of energy eaten against calories burnt), arrows beside it step a day at a time, a calendar button jumps to any day, a Today button jumps back, and new entries go on the day shown: the log button turns lilac and names the day when it isn't today. Today is amber wherever it shows.
   Each meal heads its entries with its glyph (sunrise, sun, moon, apple), its energy, and a slim bar of its protein,
   carbs and fat, drawn to scale (only the day's largest meal is full length).
   The page URL names the day (`?day=2026-11-09`), so a day can be linked to; without it the diary shows today. Entries made by this app can be edited (amount, meal, and day, which moves the entry to another day), with the pencil button or a double-click on the row (Escape or a click outside the row cancels), and deleted. Deleting asks for no confirmation: a
   deleted entry stays crossed out with an undo button until the page is reloaded. Any entry, from any day and any
   app, can be logged again for today with the button beside it (same food, amount and meal, at the current time),
   except a deleted entry or a meal prep share. On today, a + button beside this app's entries adds one more of what was
   logged: a portion or household measure (`+35 g` for a slice), or the amount as logged (`+90 g`).
4. A **Dashboard** under the diary charts the 7 days ending on the day shown: each day's protein, carbs and fat, and
   each day's energy by meal, with a table of the figures under each chart. If you allow access to your activity data,
   it sets the energy you ate against the calories you burnt: each day of the week as a line on its column (today's so
   far), with that day's surplus or deficit above it. Without that permission the dashboard leaves calories burnt out.
   Beside the log, a **totals** card keeps the day in view at every entry, without making the page any taller: the
   difference between the energy eaten and the calories burnt, signed (`−300 kcal deficit`, `+200 kcal surplus`; today's
   against the calories burnt projected to midnight: a day's BMR plus activity so far plus each hour left at its typical
   figure), a bar of the energy eaten by meal filling a track as long as the calories burnt, red past its end, with a
   triangle where the BMR ends, and each macronutrient's grams and share of the energy. Hovering over or tapping the bar
   shows the sum: + eaten − BMR − active. When the log form is taller, as when a food is picked, the card also shows each
   meal's energy and the 7 days ending on the day, each with its difference.
5. Where the site serves its API, cook a batch and eat it in shares (**Meal prep**), or keep meals you eat often
   (**Saved meals**). A saved meal is logged as one entry under its name. Its ingredients can be changed for that
   one entry, and a saved meal can be added to another as its ingredients.
6. Where the site serves its API, file a **quick note** when there's no time to log properly: a line of text or a photo,
   from the header's Quick note or from the search (Save as a quick note, Ctrl+Enter). Notes wait in the **Notes** tab,
   and in the diary of their day, uncounted, until **Log it** turns one into diary entries on its day and time.

* Design and verified API facts: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
* MVP targets, post-MVP milestones and work saved for later: [docs/ROADMAP.md](docs/ROADMAP.md)
  (tracked in [GitHub issues](https://github.com/Froussios/fitbit-nutrition-portal/issues/1))
* Decision log: [docs/DECISIONS.md](docs/DECISIONS.md)
* Food search design (milestone M1): [docs/FOOD_SEARCH.md](docs/FOOD_SEARCH.md)

## Google Cloud setup (once, by the developer)

Step-by-step checklist with troubleshooting: [issue #30](https://github.com/Froussios/fitbit-nutrition-portal/issues/30). Summary:

The app needs one Google Cloud project and OAuth client. This is how Google identifies the app; users
never create one, they just sign in with their Google account. The Google Health API has no sandbox, so
use a separate project for development.

1. Create a project in the [Google Cloud console](https://console.cloud.google.com/) and enable the
   **Google Health API**.
2. Under **Google Auth Platform**:
   * **Branding / Audience:** user type *External*, publishing status *Testing*. Add your Google account
     (and up to 100 others) as **test users**.
   * **Data access:** add the scopes `https://www.googleapis.com/auth/googlehealth.nutrition.readonly`,
     `https://www.googleapis.com/auth/googlehealth.nutrition.writeonly` and, for calories burnt on the dashboard
     (optional for users), `https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly`.
   * **Clients → Create client → Web application.** Under **Authorized JavaScript origins** add every
     origin the app runs on, for example `http://localhost:5173` (dev), `http://localhost:4173` (preview)
     and `https://<github-user>.github.io` (Pages). Under **Authorized redirect URIs** add `auth-callback.html`
     on each of them, for example `http://localhost:5173/auth-callback.html` and
     `https://<github-user>.github.io/<repository>/auth-callback.html`.
3. Copy the client ID. It is public (it identifies the app; it is not a secret). Put it in `.env.local`
   as `VITE_GOOGLE_CLIENT_ID=...` (see `.env.example`), or in the `GOOGLE_CLIENT_ID` repository variable
   for deployments.

Each user must also have opened the **Google Health app** on a phone and signed in once. Otherwise the API
answers `ACCOUNT_NOT_LINKED`, which the app detects and explains.

## Run locally

Requires Node.js 20.19+ or 22.12+.

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:5173. Without `VITE_GOOGLE_CLIENT_ID`, a "Developer setup" screen asks for the
client ID instead.

| Script | What it does |
|---|---|
| `npm run dev` | Dev server on port 5173 |
| `npm test` | Unit tests (Vitest) |
| `npm run test:screenshots` | Screenshot tests of the app on a phone (Playwright, Chromium), with sign-in and Google Health faked. Add `-- --update-snapshots` to take new reference images after a deliberate change |
| `npm run typecheck` | `tsc --noEmit` for the app and the index builder |
| `npm run build:index -- --input <export.jsonl.gz>` | Build the food index into `public/food-index/` (ignored by git) from an Open Food Facts export, for local development |
| `npm run build:generics` | Rebuild `src/food/data/generics.json` (committed) from the AFCD and USDA FNDDS downloads |
| `npm run propose:servings` | Ask Claude Haiku, food by food, for natural serving sizes of generic foods without an entry in `pipeline/generic-servings.json`, then `-- --merge` the answers into it (the "Generic servings" workflow does both) |
| `npm run build:time-zones` | Rebuild `src/core/time-zone-countries.ts` (committed), which says which country each time zone is in, from the IANA time zone database in `/usr/share/zoneinfo`, or the folder given after `--` (it needs `zone.tab` and `tzdata.zi`, which macOS doesn't ship) |
| `npm run build` | Type-check and build the static site into `dist/` |
| `npm run preview` | Serve `dist/` on port 4173 |

## Deploy

`.github/workflows/ci.yml` tests and builds every push and pull request, and publishes `dist/` to
**GitHub Pages** on pushes to `main`. To enable it:

1. Repository **Settings → Pages → Source: GitHub Actions**.
2. Set `GOOGLE_CLIENT_ID` as a repository secret or variable (Settings → Secrets and variables →
   Actions) so the client ID is built in. It ends up in the published JavaScript either way: the client
   ID is a public identifier, not a credential.
3. Add the Pages origin to the OAuth client's Authorized JavaScript origins.

Any static host works. The build uses relative paths, so it can live under a sub-path.

`.github/workflows/diary-mcp.yml` deploys the Claude connector (`mcp/`, a Cloudflare Worker) when code it uses lands
on `main`. Its setup is in [mcp/README.md](mcp/README.md).

### Food index

Food search reads a static index of the Open Food Facts database hosted on **Cloudflare Pages** (design:
[docs/FOOD_SEARCH.md](docs/FOOD_SEARCH.md)). `.github/workflows/food-index.yml` builds it from the Open Food
Facts export and deploys it weekly, or when run from the Actions tab. It is never committed to git. Without
an index the app falls back to the sample foods. Product data © Open Food Facts contributors, ODbL. Generic foods come from a small committed file of Australian and US government data, shown first and tagged with their source: © Food Standards Australia New Zealand, and USDA (see `public/generics-LICENSE.txt` and `npm run build:generics`).

One-time setup:

1. Preferably create a **separate free Cloudflare account** for this project (Accounts → Create Account;
   up to five extra free accounts per user). A Pages token can edit every Pages project in its account, so
   a dedicated account keeps this project and your others fully apart.
2. In that account, create an **Account API token** with only **Account → Cloudflare Pages → Edit**, and copy
   the **account ID**.
3. In GitHub, create the environment **food-index** (Settings → Environments), limit its deployment
   branches to `main`, and add the secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` there.
   Only workflows running from `main` can then use the token.
4. Run the **Food index** workflow. It creates the Pages project `food-diary-index` on its first run (set
   the repository variable `CLOUDFLARE_PAGES_PROJECT` to use another name). It refuses to deploy to an
   existing project that is not this repository's index: every deploy carries a `food-index-owner.json`
   marker, which the next deploy checks first.
5. Give the project a custom domain: Workers & Pages → the project → **Custom domains** → set up
   `food-index.froussios.com` with **My DNS provider**, then add the CNAME it asks for at the DNS host
   (`food-index` → `food-diary-index.pages.dev`). Some networks intercept `*.pages.dev` (the University of
   Sydney's firewall does), and a domain of your own avoids that.
6. Set the **repository variable** (not a secret or an environment variable) `FOOD_INDEX_URL` to
   `https://food-index.froussios.com/`, so the CI build points the app at it. Re-run CI after changing it.
7. **Meal prep API** (optional, DR-24). The same site serves it at `/api/*`, from `functions/` with a D1 database.
   Create a second Account API token with **Account → D1 → Edit**, and add it to the **food-index** environment as
   `CLOUDFLARE_D1_TOKEN`. The next Food index run uses it to create the database `food-diary` and apply `migrations/`,
   then deploys the API with the index using `CLOUDFLARE_API_TOKEN` (attaching a database needs no D1 permission).
   Until the secret exists, deploys warn and leave the API out. Once it does, a token that can't reach D1 (it lacks the
   permission, or has expired), or a failure to prepare or deploy the API, fails the run before anything is deployed, so
   the live site keeps its API and last week's index. API changes go live only with that workflow, because a Pages
   deploy replaces the whole site. The weekly run only refreshes the food data; don't wait for it to ship an API change.
   After merging a change to `functions/`, `server/`, `migrations/` or the `src/` code they import (such as
   `src/core/prep.ts`), run it from the Actions tab with **index: reuse** (the default): it
   redeploys the last index build, kept in the Actions cache, with the API, in a few minutes. **index: rebuild** reads
   the Open Food Facts export again (about 40 minutes), as the weekly run always does. So does a run that finds no
   build cached from the current builder code: a change to the builder, or to any file it imports, rebuilds.

   To run the API locally: `npx wrangler d1 migrations apply DB --local`, then `npx wrangler pages dev` (it serves
   `food-index-dist/` and `/api/*`).

## Project layout

```
src/
  core/      domain logic, no I/O: units, nutrients, food model, Open Food Facts normaliser, ids, time, dashboard sums
  health/    Google Health API types (from the discovery document), client and mapping
  auth/      Google sign-in: popup, checks on Google's answer
  food/      FoodCatalog interface, the static index engine and catalogue, sample foods
  ai/        the optional on-device model that reads amounts the rules refuse and suggests spellings
  ui/        DOM helpers, log form, food search combobox, diary table, dashboard charts, meal prep, saved meal and notes tabs, builder
  prep/      the browser's client for the meal prep, saved meal and quick note API
  main.ts    app shell
pipeline/    food index builder (Open Food Facts export → public/food-index/), generic foods builder
functions/   Cloudflare Pages Function for /api/* on the food index's site (meal prep, saved meals, quick notes; DR-24)
server/      the meal prep, saved meal and quick note API: requests, ID token checks, D1 storage
migrations/  the database's schema (D1), applied in order
tests/       Vitest unit tests
docs/        architecture and decisions
```

## Known limitations (see the architecture doc)

* Access tokens last about an hour; click **Continue** when asked. Long-lived sessions are planned for a
  later milestone (they need refresh tokens, which Google only issues through the client secret).
* The app never queries the public Open Food Facts API (its rate limits are too low). Food search uses our
  own static index of the Open Food Facts export, matching exact words (no typo tolerance).
* Only entries made by this app can be edited or deleted (the write scope covers only the app's own data).
* While the OAuth app is in *Testing*, only listed test users (up to 100) can sign in.
