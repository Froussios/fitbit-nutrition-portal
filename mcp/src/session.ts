/** Short signed cookies for the setup page: who signed in, and the sign-in in progress. HMAC-SHA256 with COOKIE_KEY. */

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function key(secret: string): Promise<CryptoKey> {
  if (!secret || secret.length < 32) throw new Error("COOKIE_KEY must be at least 32 characters.");
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

/** `payload` signed, to put in a cookie. `exp` (epoch ms) is added. */
export async function seal(secret: string, payload: Record<string, unknown>, ttlMs: number, now = Date.now()): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify({ ...payload, exp: now + ttlMs })));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), enc.encode(body)));
  return `${body}.${b64url(sig)}`;
}

/** The payload, if the signature holds and it hasn't expired. */
export async function unseal<T extends Record<string, unknown>>(secret: string, value: string | undefined, now = Date.now()): Promise<T | undefined> {
  if (!value) return undefined;
  const [body, sig, extra] = value.split(".");
  if (!body || !sig || extra !== undefined) return undefined;
  let valid = false;
  try {
    valid = await crypto.subtle.verify("HMAC", await key(secret), fromB64url(sig), enc.encode(body));
  } catch {
    return undefined;
  }
  if (!valid) return undefined;
  try {
    const payload = JSON.parse(new TextDecoder().decode(fromB64url(body))) as T & { exp?: unknown };
    return typeof payload.exp === "number" && payload.exp > now ? payload : undefined;
  } catch {
    return undefined;
  }
}

export function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** A `__Host-` cookie: secure, this host only, path /, not sent from other sites. */
export function setCookie(name: string, value: string, maxAgeS: number): string {
  return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAgeS}`;
}

export function clearCookie(name: string): string {
  return `${name}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
}
