// The small standalone pages the emailed links land on (confirm, unsubscribe).
// Plain HTML from a route handler: they must work from any mail client's
// in-app browser with no JavaScript and no app shell.

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** `title` is escaped here; `bodyHtml` is markup the caller has already escaped. */
export function htmlPage(title: string, bodyHtml: string, status = 200): Response {
  const safeTitle = escapeHtml(title);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${safeTitle}</title>
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="robots" content="noindex">
    <style>body{font-family:system-ui;background:#0b0d10;color:#e6e8eb;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px;box-sizing:border-box}
    .card{background:#11141a;border:1px solid #1f242b;border-radius:12px;padding:32px;max-width:480px;text-align:center}
    h1{margin:0 0 12px;font-size:22px}a{color:#4f9eff}
    button{font:inherit;font-weight:600;color:#fff;background:#6366f1;border:0;border-radius:10px;padding:12px 22px;cursor:pointer}
    button:focus-visible,a:focus-visible{outline:2px solid #a5b4fc;outline-offset:2px}</style></head>
    <body><main class="card"><h1>${safeTitle}</h1>${bodyHtml}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      // These URLs carry a signed token: keep them out of caches, and out of
      // the Referer of any link that leaves the site.
      "cache-control": "no-store",
      "referrer-policy": "same-origin",
    },
  });
}
