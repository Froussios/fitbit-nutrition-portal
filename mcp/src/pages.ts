/** The Worker's few pages: plain HTML, every value escaped, styles and the one script allowed by a per-page nonce. */

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Marks text as already HTML. */
export interface Html {
  readonly html: string;
}

export const raw = (html: string): Html => ({ html });

/** A template tag that escapes every value unless it is Html. Arrays are joined. */
export function html(strings: TemplateStringsArray, ...values: unknown[]): Html {
  let out = strings[0] ?? "";
  values.forEach((v, i) => {
    out += render(v) + (strings[i + 1] ?? "");
  });
  return { html: out };
}

function render(v: unknown): string {
  if (v === undefined || v === null || v === false) return "";
  if (Array.isArray(v)) return v.map(render).join("");
  if (typeof v === "object" && "html" in (v as object)) return (v as Html).html;
  return escapeHtml(String(v));
}

const STYLE = `
body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;color:#1c1c1c;background:#fafaf7}
h1{font-size:1.4rem}h2{font-size:1.1rem;margin-top:2rem}
.card{background:#fff;border:1px solid #ddd;border-radius:8px;padding:1rem 1.25rem;margin:1rem 0}
button{font:inherit;padding:.5rem 1rem;border-radius:6px;border:1px solid #888;background:#fff;cursor:pointer}
button.primary{background:#1f5f3f;color:#fff;border-color:#1f5f3f}
code,.mono{font-family:ui-monospace,monospace;word-break:break-all;background:#f0f0ea;padding:.1rem .3rem;border-radius:4px}
.muted{color:#666;font-size:.9rem}.warn{color:#8a3b00}
table{border-collapse:collapse;width:100%;font-size:.9rem}td,th{text-align:left;padding:.3rem;border-bottom:1px solid #eee;vertical-align:top}
form.inline{display:inline}
`;

export function page(title: string, body: Html, opts: { nonce: string; script?: string; status?: number; headers?: Headers }): Response {
  const doc = html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="same-origin">
<title>${title}</title><style nonce="${opts.nonce}">${raw(STYLE)}</style></head>
<body>${body}${opts.script ? html`<script nonce="${opts.nonce}">${raw(opts.script)}</script>` : ""}</body></html>`;
  const headers = new Headers(opts.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set(
    "Content-Security-Policy",
    `default-src 'none'; style-src 'nonce-${opts.nonce}'; script-src 'nonce-${opts.nonce}'; form-action 'self' https://accounts.google.com; frame-ancestors 'none'; base-uri 'none'`,
  );
  headers.set("X-Frame-Options", "DENY");
  // same-origin, not no-referrer: with no-referrer, browsers send `Origin: null` on this site's own form posts, and the
  // setup forms' origin check refuses them. Other sites still get no Referer.
  headers.set("Referrer-Policy", "same-origin");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(doc.html, { status: opts.status ?? 200, headers });
}

export function nonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function messagePage(title: string, message: Html | string, status = 400, extra?: Html): Response {
  return page(title, html`<h1>${title}</h1><div class="card"><p>${message}</p>${extra ?? ""}</div>`, { nonce: nonce(), status });
}
