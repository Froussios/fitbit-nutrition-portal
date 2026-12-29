# Food diary connector for Claude (MCP server)

A Cloudflare Worker that lets Claude read and write your food diary through the Google Health API, as you. It is a
remote MCP server (Streamable HTTP, at `/mcp`) with its own OAuth server for Claude, and it signs in to Google with the
diary app's own client ID, so entries it logs are the app's and either side can change them. Design and reasons:
[DR-60](../docs/DECISIONS.md).

## What Claude can do

| Tool | What it does |
|---|---|
| `get_day`, `get_days` | Read a day's entries and totals (up to 14 days at once). |
| `search_food`, `get_food` | Look foods up in the same catalogue as the app (AFCD, USDA, Open Food Facts, generics). |
| `log_food` | Log a food from the catalogue, with amount, unit, meal and time. |
| `log_custom_food` | Log a food that isn't in the catalogue, from its per-100 g or per-100 ml label. |
| `change_entry` | Change the amount, meal, day or time of an entry the app or Claude logged. |
| `delete_entry` | Delete an entry the app or Claude logged. Deleting a meal prep share gives it back to the prep. |
| `get_saved_meals`, `log_saved_meal` | Read the saved meals, and log one (or several servings) as one entry under its name. |
| `save_meal` | Save a new saved meal from catalogue foods. |
| `get_meal_preps`, `log_meal_prep` | Read the meal preps with what is left, and log a share of one (`1/6`, `25%`, `rest`). |
| `save_meal_prep` | Save a new meal prep from catalogue foods and the raw amounts that went in. |

Every write needs a `reason`, which is kept with the write. The server's instructions tell Claude to write only on
your request, report every write, and never revise past entries unasked. Entries Claude logs have ids starting `a-`
and show a "Claude" badge in the diary. The setup page lists everything Claude wrote in the last 180 days.

Claude can't change another app's entries or a meal prep share (a share is deleted and logged again), and can't edit,
delete or discard a saved meal or prep: do that in the app. Saved meals and preps go through the app's meal prep API
(DR-24) with the Google ID token that comes with each sign-in, so they need no setup of their own (DR-68).

## One-time setup

You need a Cloudflare account with a workers.dev subdomain (open Workers & Pages once to choose one), the Google Cloud
project of the diary app, and admin rights on this repository. The Cloudflare token and the Google client secret are
the only secrets, and they live in GitHub's `diary-mcp` environment, never in the repo.

### 1. Google Cloud

1. In APIs & Services, Credentials, open the app's **Web client** (`805673000340-lb1t…`) and add this authorised
   redirect URI: `https://food-diary-mcp.<subdomain>.workers.dev/callback`, with your workers.dev subdomain. Each
   deploy's summary shows the exact address.
2. In the OAuth consent screen, move the app to **In production** (unverified is fine for known accounts). In
   Testing, Google expires refresh tokens after 7 days and Claude would be disconnected weekly.

### 2. GitHub deploy

The `Claude connector` workflow (`.github/workflows/diary-mcp.yml`) deploys the Worker whenever code it uses lands on
main, and from the Actions tab. On its first run it makes the KV namespace and a random `COOKIE_KEY`, and later runs
reuse both.

1. In Cloudflare, profile icon, Settings, User settings, API credentials, API tokens, create a token from the **Edit
   Cloudflare Workers** template, limited to your account. It needs no zone.
2. In GitHub, Settings, Environments, make an environment named `diary-mcp`, limited to the `main` branch. Add these
   secrets to it:
   - `CLOUDFLARE_API_TOKEN`: the token from step 1.
   - `CLOUDFLARE_ACCOUNT_ID`: the account to deploy to (Ctrl+K, "Copy account ID").
   - `GOOGLE_CLIENT_SECRET`: the Web client's secret from step 1 of Google Cloud. If the console no longer shows it,
     add a new secret on the client. The old one keeps working.
3. In the Actions tab, run **Claude connector**. It serves the Worker at the account's workers.dev address and shows it
   in the run's summary. froussios.com's DNS is at GoDaddy, not Cloudflare, so it can't host a custom domain there
   (DR-60).

### 3. Allow your account

1. Open `/setup` at the Worker's address and sign in with Google. It shows your Google account ID and says it
   isn't allowed yet.
2. Add a variable `ALLOWED_SUBS` to the `diary-mcp` environment with that ID (comma-separated for more than one), and
   run **Claude connector** again. The ID stays out of the repo, which is public.

<details><summary>Deploying by hand instead</summary>

```sh
npx wrangler@4 login
npx wrangler@4 kv namespace create OAUTH_KV
```

Put the printed `id` in `mcp/wrangler.jsonc` in place of `00000000000000000000000000000000`, your account ID in
`ALLOWED_SUBS` and the Worker's workers.dev address in `PUBLIC_URL` (don't commit any of them). Then:

```sh
npx wrangler@4 secret put GOOGLE_CLIENT_SECRET -c mcp/wrangler.jsonc
openssl rand -base64 48 | npx wrangler@4 secret put COOKIE_KEY -c mcp/wrangler.jsonc
npx wrangler@4 deploy -c mcp/wrangler.jsonc
```

`COOKIE_KEY` signs the setup page's cookies (at least 32 characters). Every deploy replaces the Worker's variables, so a
by-hand deploy without your ID in `ALLOWED_SUBS` locks everyone out until the next one.

To move a by-hand deploy to the workflow, set the environment's `KV_TITLE` variable to your namespace's title (shown in
the Cloudflare dashboard under Workers KV). Otherwise the workflow makes a new, empty namespace: Claude has to connect
again and the setup page's write log starts over.

</details>

### 4. Connect Claude

1. On the setup page, press **Make a connection for Claude**. It shows a server URL, a client ID and a client secret.
   The secret is shown once.
2. In Claude, open Settings, Connectors, **Add custom connector**. Server URL is the Worker's address plus `/mcp`;
   under Advanced settings, paste the client ID and secret.
3. Press Connect. The connector's own page asks whether to let Claude in, then Google asks you to sign in. Use the
   same Google account.

The connection lasts 30 days without use and 180 days at most, then Claude asks you to connect again. To cut it off,
press **Disconnect** or **Remove** on the setup page. That leaves the diary app signed in.

## Local development

```sh
npm run mcp:dev
```

For local runs, put `PUBLIC_URL=http://localhost:8787` and the secrets in `mcp/.dev.vars` (ignored by git). Google
sign-in needs `http://localhost:8787/callback` as a redirect URI on the client.

Tests run with the rest of the repo (`npm test`): `tests/mcp-server.test.ts` and `tests/mcp-auth.test.ts`.

## The Claude chat in the app

The same Worker runs the diary app's Claude chat (DR-69) at `/chat/`: Claude Sonnet with the tools above and web search,
with chats kept per Google account in the Worker's KV. It is off until both of these are set:

1. **The API key.** Make an API key in the [Claude Console](https://platform.claude.com/) (Settings, API keys) and buy
   some credits there: a Pro plan includes none (Max and Ultra include monthly credits, claimed by linking the Console
   organization in claude.ai's billing settings; the key must come from that organization). Add it as the secret
   `ANTHROPIC_API_KEY` of the `diary-mcp` environment and run **Claude connector** again. If the Console has web
   search turned off for the organization, turn it on there, or the chat answers without it.
2. **The app's build.** Add a repository variable `CHAT_URL` with the Worker's address
   (`https://food-diary-mcp.<subdomain>.workers.dev/`, as the deploy's summary shows it) and re-run CI on main.

Each person may spend `CHAT_DAILY_CAP_USD` (in `wrangler.jsonc`, 0.05 US dollars) a day; past it the chat stops until
the next day. The browser origins it answers are `CHAT_ORIGINS`.

## Notes and limits

- **Who can connect:** only accounts in `ALLOWED_SUBS`, and only to a client they made. Opening this to the public
  means dropping the allowlist and getting the OAuth app verified.
- **Cost:** the free Workers plan allows 10 ms of CPU per request. Food search over the bundled catalogue may need the
  paid plan if requests start failing with CPU limit errors.
- **Time zone:** the consent page records your browser's time zone, and times are logged in it. Reconnect after moving.
