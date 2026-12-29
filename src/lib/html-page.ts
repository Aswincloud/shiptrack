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
    <style>
    /* The site's colours, copied from globals.css: these pages load nothing. */
    :root{--page:#f4f7f3;--ink:#0f2e26;--go:#0f2e26;--on-go:#fff;--band:#ffc531}
    @media (prefers-color-scheme:dark){:root{--page:#0c1613;--ink:#e9f1ec;--go:#ffc531;--on-go:#0f2e26;--band:#f2b521}}
    *{box-sizing:border-box}
    body{margin:0;background:var(--page);color:var(--ink);font:17px/1.5 "Anek Latin","Mukta","Noto Sans",system-ui,sans-serif}
    header{background:var(--band);color:#0f2e26;padding:18px 24px 30px}
    header a{color:inherit;text-decoration:none;font-weight:800}
    h1{margin:26px 0 0;font-size:clamp(30px,7vw,48px);line-height:1.08;letter-spacing:-.015em;text-wrap:balance}
    header>*,main>*{max-width:640px;margin-left:auto;margin-right:auto}header a{display:block}
    main{padding:22px 24px 40px}main a{color:inherit}
    button{font:inherit;font-weight:700;color:var(--on-go);background:var(--go);border:0;border-radius:8px;padding:12px 24px;cursor:pointer}
    code{font:inherit;font-weight:700}
    button:focus-visible,a:focus-visible{outline:3px solid currentColor;outline-offset:3px}
    /* Its own text colour would vanish against the page. */
    button:focus-visible{outline-color:var(--ink)}</style></head>
    <body><header><a href="/">ShipTrack</a><h1>${safeTitle}</h1></header><main>${bodyHtml}</main></body></html>`;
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
