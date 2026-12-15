/**
 * The Worker's pages: the consent page Claude's connection starts at, Google's callback, and the setup page where the
 * owner makes Claude's client ID and secret, sees what Claude wrote, and disconnects it.
 *
 * Order of a connection (design doc, security review fix 1): Claude opens /authorize; this Worker's own consent page
 * shows who is asking and where the tokens go; only after the person approves does Google's consent screen open; at
 * the callback the Google account must be on the allow list and must be the one that made the client.
 */

import type { AuthRequest, OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { KeyLookup } from "../../server/auth";
import { allowedSubs, type Env } from "./env";
import { authorizeUrl, DIARY_SCOPES, exactScopes, exchangeCode, IDENTITY_SCOPES, pkcePair, randomToken, type GoogleClient } from "./google";
import type { GrantProps } from "./grant";
import { html, messagePage, nonce, page, raw, type Html } from "./pages";
import { clearCookie, readCookie, seal, setCookie, unseal } from "./session";
import { clientOwner, clientsOf, forgetClient, recentWrites, setClientOwner } from "./store";
import { isTimeZone } from "./zone";

/** The scope Claude's tokens carry: the whole diary, read and write. */
export const DIARY_SCOPE = "diary";
/** Where Claude sends people back after connecting. Both, as Claude may use either host. */
export const CLAUDE_REDIRECT_URIS = ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"];

const SETUP_SESSION = "__Host-setup";
const SETUP_LOGIN = "__Host-setup-login";
const SETUP_STATE_PREFIX = "setup.";
const SESSION_TTL_MS = 30 * 60 * 1000;
const LOGIN_TTL_MS = 10 * 60 * 1000;

export interface WebDeps {
  readonly helpers: OAuthHelpers;
  readonly keys: KeyLookup;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
}

function google(env: Env, deps: WebDeps): GoogleClient {
  return { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}) };
}

const redirect = (location: string, headers = new Headers()) => {
  headers.set("Location", location);
  headers.set("Cache-Control", "no-store");
  return new Response(null, { status: 302, headers });
};

/** The OAuth error redirect to Claude, for a request the library validated. */
export function deniedRedirect(request: Pick<AuthRequest, "redirectUri" | "state" | "issuer">, description: string): string {
  const url = new URL(request.redirectUri);
  url.searchParams.set("error", "access_denied");
  url.searchParams.set("error_description", description);
  if (request.state) url.searchParams.set("state", request.state);
  if (request.issuer) url.searchParams.set("iss", request.issuer);
  return url.href;
}

/**
 * A form POST from this site. Browsers send Origin on every POST, and another site's is refused. Where a browser sends
 * `Origin: null` or none (a strict referrer policy can cause it), Sec-Fetch-Site, which pages can't set, decides.
 */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  if (origin && origin !== "null") return origin === new URL(request.url).origin;
  return request.headers.get("Sec-Fetch-Site") === "same-origin";
}

/** The form fields of a POST, or undefined when the body isn't a form (never throws). */
async function readForm(request: Request): Promise<FormData | undefined> {
  const type = request.headers.get("Content-Type") ?? "";
  if (!/^(application\/x-www-form-urlencoded|multipart\/form-data)\b/i.test(type)) return undefined;
  try {
    return await request.formData();
  } catch {
    return undefined;
  }
}

export async function handleWeb(request: Request, env: Env, deps: WebDeps): Promise<Response> {
  const url = new URL(request.url);
  try {
    if (url.pathname === "/authorize" && request.method === "GET") return await consentPage(request, env, deps);
    if (url.pathname === "/authorize" && request.method === "POST") return await consentAnswer(request, env, deps);
    if (url.pathname === "/callback" && request.method === "GET") {
      const state = url.searchParams.get("state") ?? "";
      return state.startsWith(SETUP_STATE_PREFIX) ? await setupCallback(request, env, deps) : await connectCallback(request, env, deps);
    }
    if (url.pathname === "/" && request.method === "GET") return redirect("/setup");
    if (url.pathname === "/setup" && request.method === "GET") return await setupPage(request, env, deps);
    if (url.pathname.startsWith("/setup/") && request.method === "POST") {
      if (!sameOrigin(request)) return messagePage("Not allowed", "This form can only be sent from this site.", 403);
      return await setupAction(request, env, deps, url.pathname.slice("/setup/".length));
    }
    return new Response("Not found", { status: 404 });
  } catch (e) {
    // A request the OAuth library refused: send the person back to Claude when it is safe, else explain here.
    const err = e as { redirectTo?: unknown; description?: unknown };
    if (typeof err?.redirectTo === "string") return redirect(err.redirectTo);
    if (typeof err?.description === "string") return messagePage("This connection can't go ahead", err.description);
    throw e;
  }
}

// ---- Connecting Claude ---------------------------------------------------------------------------------------------

async function consentPage(request: Request, env: Env, deps: WebDeps): Promise<Response> {
  const { helpers } = deps;
  const authRequest = await helpers.parseAuthRequest(request);
  const client = await helpers.lookupClient(authRequest.clientId);
  if (!client || !(await clientOwner(env.OAUTH_KV, authRequest.clientId))) {
    return messagePage("Unknown connection", "This client ID wasn't made on this server's setup page, or it has been removed. Make one on the setup page and enter it in Claude.");
  }
  const consent = await helpers.describeConsent(authRequest);
  const { handle, headers } = await helpers.beginConsent(authRequest);
  const n = nonce();
  const body = html`<h1>Connect Claude to your food diary?</h1>
<div class="card">
<p><strong>${consent.clientName}</strong> (client <span class="mono">${consent.clientId}</span>) is asking to read and write your food diary.</p>
<p>After you allow it, your access goes to <strong>${consent.redirectHost}</strong>.${consent.redirectHost === "claude.ai" || consent.redirectHost === "claude.com" ? "" : html` <span class="warn">That isn't Claude. Only continue if you expect it.</span>`}</p>
<p>It will be able to read every entry in your diary, log new ones, and change or delete the entries this app and Claude logged.</p>
<p class="muted">Next, Google asks you to sign in. Use the Google account whose diary this is, the same one that made this connection on the setup page.</p>
<form method="post" action="/authorize">
<input type="hidden" name="handle" value="${handle}">
<input type="hidden" name="zone" id="zone" value="">
<button class="primary" name="action" value="approve">Continue to Google</button>
<button name="action" value="deny">Cancel</button>
</form>
<p class="muted">Times in the diary use your time zone: <span id="zone-shown">this device's</span>.</p>
</div>`;
  const script = `try{var z=Intl.DateTimeFormat().resolvedOptions().timeZone;document.getElementById("zone").value=z;document.getElementById("zone-shown").textContent=z}catch(e){}`;
  return page("Connect Claude to your food diary", body, { nonce: n, script, headers });
}

async function consentAnswer(request: Request, env: Env, deps: WebDeps): Promise<Response> {
  const { helpers } = deps;
  const form = await readForm(request);
  if (!form) return messagePage("Something went wrong", "That form didn't arrive in a shape this page understands.", 400);
  const handle = String(form.get("handle") ?? "");
  if (form.get("action") !== "approve") {
    const denied = await helpers.denyConsent(request, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  const approved = await helpers.approveConsent(request, handle, { scope: [DIARY_SCOPE] });
  const zoneAsked = String(form.get("zone") ?? "");
  const zone = isTimeZone(zoneAsked) ? zoneAsked : (env.DEFAULT_TIME_ZONE ?? "UTC");
  const { verifier, challenge } = await pkcePair();
  const { state, headers } = await helpers.beginUpstream(approved.request, { data: { verifier, zone }, headers: approved.headers });
  const target = authorizeUrl({ clientId: env.GOOGLE_CLIENT_ID, redirectUri: callbackUrl(request), state, challenge, scopes: DIARY_SCOPES, offline: true });
  return redirect(target, headers);
}

function callbackUrl(request: Request): string {
  return new URL("/callback", request.url).href;
}

/** Why a Google sign-in failed, for the Worker's logs. Error messages here carry no codes or tokens (google.ts, server/auth.ts). */
function logSignInFailure(where: "connect" | "setup", e: unknown): void {
  const message = e instanceof Error ? `${e.name}: ${e.message}` : "unknown error";
  console.error(`Google sign-in failed (${where}): ${message.slice(0, 300)}`);
}

async function connectCallback(request: Request, env: Env, deps: WebDeps): Promise<Response> {
  const { helpers } = deps;
  const url = new URL(request.url);
  const resumed = await helpers.finishUpstream<{ verifier: string; zone: string }>(request);
  const back = (why: string) => html`<p><a href="${deniedRedirect(resumed.request, why)}">Back to Claude</a></p>`;
  const refuse = (title: string, message: Html | string, why: string) => {
    const res = messagePage(title, message, 403, back(why));
    for (const c of resumed.headers.getSetCookie?.() ?? []) res.headers.append("Set-Cookie", c);
    return res;
  };
  const code = url.searchParams.get("code");
  if (!code) return redirect(deniedRedirect(resumed.request, "Google sign-in was cancelled."), resumed.headers);

  let signedIn: Awaited<ReturnType<typeof exchangeCode>>;
  try {
    signedIn = await exchangeCode(google(env, deps), { code, verifier: resumed.data.verifier, redirectUri: callbackUrl(request), keys: deps.keys, ...(deps.now ? { now: deps.now() } : {}) });
  } catch (e) {
    // Google refused the code (used twice, expired) or its ID token didn't check out.
    logSignInFailure("connect", e);
    return refuse("Google sign-in didn't finish", "Google didn't complete the sign-in. Connect again from Claude.", "Google sign-in could not be completed.");
  }
  const { sub, tokens, scopes } = signedIn;
  if (!allowedSubs(env).has(sub)) {
    return refuse("This Google account can't connect", html`This server isn't open to this Google account yet. Its ID is <span class="mono">${sub}</span>.`, "This Google account is not allowed on this server.");
  }
  const owner = await clientOwner(env.OAUTH_KV, resumed.request.clientId);
  if (owner !== sub) {
    return refuse("Wrong Google account", "This connection was made by another Google account. Sign in with the account that made it on the setup page, or make a new one there.", "The Google account is not the one that made this client.");
  }
  if (!exactScopes(scopes, DIARY_SCOPES)) {
    return refuse("Some access wasn't given", "Claude needs both reading and writing your diary. Connect again and leave both ticked on Google's screen.", "Google did not grant the diary scopes.");
  }
  if (!tokens.refreshToken) {
    return refuse("Google didn't let the connection last", "Google gave no lasting access. Connect again.", "No refresh token from Google.");
  }
  const props: GrantProps = { sub, zone: resumed.data.zone, google: tokens };
  const { redirectTo } = await helpers.completeAuthorization({
    request: resumed.request,
    userId: sub,
    metadata: { label: "Claude", connectedAt: new Date(deps.now?.() ?? Date.now()).toISOString(), zone: props.zone },
    scope: resumed.request.scope,
    props,
    // Connecting again with the same client replaces the old connection.
    revokeExistingGrants: true,
  });
  return redirect(redirectTo, resumed.headers);
}

// ---- The setup page ------------------------------------------------------------------------------------------------

interface SetupSession extends Record<string, unknown> {
  readonly sub: string;
}

async function session(request: Request, env: Env): Promise<SetupSession | undefined> {
  return unseal<SetupSession>(env.COOKIE_KEY, readCookie(request, SETUP_SESSION));
}

async function setupCallback(request: Request, env: Env, deps: WebDeps): Promise<Response> {
  const url = new URL(request.url);
  const login = await unseal<{ state: string; verifier: string }>(env.COOKIE_KEY, readCookie(request, SETUP_LOGIN));
  const headers = new Headers();
  headers.append("Set-Cookie", clearCookie(SETUP_LOGIN));
  const code = url.searchParams.get("code");
  if (!login || login.state !== url.searchParams.get("state") || !code) return redirect("/setup", headers);
  let sub: string;
  try {
    ({ sub } = await exchangeCode(google(env, deps), { code, verifier: login.verifier, redirectUri: callbackUrl(request), keys: deps.keys, ...(deps.now ? { now: deps.now() } : {}) }));
  } catch (e) {
    logSignInFailure("setup", e);
    const res = messagePage("Google sign-in didn't finish", "Google didn't complete the sign-in.", 400, html`<p><a href="/setup">Try again</a></p>`);
    res.headers.append("Set-Cookie", clearCookie(SETUP_LOGIN));
    return res;
  }
  headers.append("Set-Cookie", setCookie(SETUP_SESSION, await seal(env.COOKIE_KEY, { sub }, SESSION_TTL_MS), SESSION_TTL_MS / 1000));
  return redirect("/setup", headers);
}

const signInForm = html`<form method="post" action="/setup/sign-in"><button class="primary">Sign in with Google</button></form>`;

async function setupPage(request: Request, env: Env, deps: WebDeps, created?: { clientId: string; clientSecret: string }): Promise<Response> {
  const n = nonce();
  const me = await session(request, env);
  const server = new URL("/mcp", request.url).href;
  if (!me) {
    return page(
      "Food diary for Claude",
      html`<h1>Food diary for Claude</h1><div class="card"><p>This server lets Claude read and write your food diary. Sign in with the Google account whose diary it is to set up a connection.</p>${signInForm}<p class="muted">Signing in here only tells this page who you are. It gives no access to your diary.</p></div>`,
      { nonce: n },
    );
  }
  if (!allowedSubs(env).has(me.sub)) {
    return page(
      "Food diary for Claude",
      html`<h1>Not open to this account yet</h1><div class="card"><p>This server only works for the accounts on its list. Your Google account ID is <span class="mono">${me.sub}</span>.</p><p class="muted">If this is your server, add that ID to ALLOWED_SUBS in its settings.</p>${signOut}</div>`,
      { nonce: n },
    );
  }
  const [clients, grants, writes] = await Promise.all([clientsOf(env.OAUTH_KV, me.sub), deps.helpers.listUserGrants(me.sub), recentWrites(env.OAUTH_KV, me.sub)]);
  const madeNow = created
    ? html`<div class="card"><h2>Your new connection</h2>
<p>In Claude, open Settings, then Connectors, and add a custom connector with these. The secret is shown only this once.</p>
<p>Server URL<br><span class="mono">${server}</span></p>
<p>Client ID<br><span class="mono">${created.clientId}</span></p>
<p>Client secret<br><span class="mono">${created.clientSecret}</span></p></div>`
    : "";
  const clientRows = clients.map(
    (c) => html`<tr><td class="mono">${c.clientId}</td><td>${new Date(c.createdAt).toISOString().slice(0, 10)}</td><td>${grants.items.some((g) => g.clientId === c.clientId) ? "Connected" : "Not connected"}</td>
<td><form class="inline" method="post" action="/setup/remove-client"><input type="hidden" name="client_id" value="${c.clientId}"><button>Remove</button></form></td></tr>`,
  );
  const grantRows = grants.items.map(
    (g) => html`<tr><td class="mono">${g.clientId}</td><td>${new Date(g.createdAt * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC</td><td>${String(g.metadata?.zone ?? "")}</td>
<td><form class="inline" method="post" action="/setup/disconnect"><input type="hidden" name="grant_id" value="${g.id}"><button>Disconnect</button></form></td></tr>`,
  );
  const writeRows = writes.map(
    (w) => html`<tr><td>${new Date(w.at).toISOString().slice(0, 16).replace("T", " ")}</td><td>${w.tool.replace(/_/g, " ")}</td><td>${w.food}<br><span class="muted">${w.day}, ${w.entryId}</span></td><td>${w.note}</td></tr>`,
  );
  const body = html`<h1>Food diary for Claude</h1>
${madeNow}
<div class="card"><h2>Connections for Claude</h2>
${clients.length ? html`<table><tr><th>Client ID</th><th>Made</th><th>State</th><th></th></tr>${clientRows}</table>` : html`<p>None yet.</p>`}
<form method="post" action="/setup/new-client"><p><button class="primary">Make a connection for Claude</button></p></form>
<p class="muted">Removing a connection also disconnects it.</p></div>
<div class="card"><h2>Connected now</h2>
${grants.items.length ? html`<table><tr><th>Client ID</th><th>Since</th><th>Time zone</th><th></th></tr>${grantRows}</table>` : html`<p>Nothing is connected.</p>`}
<p class="muted">A connection ends after 30 days unused, and after 180 days in any case. Disconnecting here leaves the diary app signed in.</p></div>
<div class="card"><h2>What Claude wrote</h2>
${writes.length ? html`<table><tr><th>When (UTC)</th><th>What</th><th>Entry</th><th>Claude's reason</th></tr>${writeRows}</table>` : html`<p>Nothing yet.</p>`}</div>
${signOut}`;
  return page("Food diary for Claude", body, { nonce: n });
}

const signOut = html`<form method="post" action="/setup/sign-out"><button>Sign out of this page</button></form>`;

async function setupAction(request: Request, env: Env, deps: WebDeps, action: string): Promise<Response> {
  if (action === "sign-in") {
    const { verifier, challenge } = await pkcePair();
    const state = SETUP_STATE_PREFIX + randomToken(24);
    const headers = new Headers();
    headers.append("Set-Cookie", setCookie(SETUP_LOGIN, await seal(env.COOKIE_KEY, { state, verifier }, LOGIN_TTL_MS), LOGIN_TTL_MS / 1000));
    return redirect(authorizeUrl({ clientId: env.GOOGLE_CLIENT_ID, redirectUri: callbackUrl(request), state, challenge, scopes: IDENTITY_SCOPES, offline: false }), headers);
  }
  if (action === "sign-out") {
    const headers = new Headers();
    headers.append("Set-Cookie", clearCookie(SETUP_SESSION));
    return redirect("/setup", headers);
  }
  const me = await session(request, env);
  if (!me || !allowedSubs(env).has(me.sub)) return redirect("/setup");
  const form = await readForm(request);
  if (!form) return messagePage("Something went wrong", "That form didn't arrive in a shape this page understands.", 400);
  switch (action) {
    case "new-client": {
      const client = await deps.helpers.createClient({
        clientName: "Claude",
        redirectUris: CLAUDE_REDIRECT_URIS,
        // Left unset, the library takes the secret by either method (basic or post), whichever Claude sends.
        grantTypes: ["authorization_code", "refresh_token"],
        responseTypes: ["code"],
      });
      await setClientOwner(env.OAUTH_KV, client.clientId, me.sub);
      return setupPage(request, env, deps, { clientId: client.clientId, clientSecret: client.clientSecret ?? "" });
    }
    case "remove-client": {
      const clientId = String(form.get("client_id") ?? "");
      if ((await clientOwner(env.OAUTH_KV, clientId)) !== me.sub) return redirect("/setup");
      for (const g of (await deps.helpers.listUserGrants(me.sub)).items) if (g.clientId === clientId) await deps.helpers.revokeGrant(g.id, me.sub);
      await deps.helpers.deleteClient(clientId);
      await forgetClient(env.OAUTH_KV, clientId, me.sub);
      return redirect("/setup");
    }
    case "disconnect": {
      // revokeGrant is keyed by the account too, so a grant ID from another account does nothing.
      await deps.helpers.revokeGrant(String(form.get("grant_id") ?? ""), me.sub);
      return redirect("/setup");
    }
    default:
      return new Response("Not found", { status: 404 });
  }
}

