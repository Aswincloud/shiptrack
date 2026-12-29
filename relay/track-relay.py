#!/usr/bin/env python3
"""
track-relay.py - general tracking relay for ShipTrack (India egress).

One small service on the operator's home server replacing the old
tpc-relay: several Indian couriers only answer (or only answer usefully)
from Indian ISP networks, while ShipTrack itself runs on Cloudflare. This
relay makes those upstream requests from here and passes the upstream body
straight back. It is deliberately NOT a general proxy:

  - three carriers, hardcoded upstreams; only the tracking number varies:
        GET /tpc/track?podno=<consignment>   (legacy alias: GET /track?podno=)
        GET /dtdc/track?awb=<AWB>
        GET /indiapost/track?article=<ARTICLE>
  - every route except /healthz must carry X-Relay-Secret equal to the
    configured secret (compared in constant time), otherwise 401
  - tracking numbers must match the same format checks the ShipTrack
    carriers apply, so the relay can't be aimed at arbitrary URLs/paths

TPC: fetches the plain-text mobile feed at tpcglobe.com (no captcha, no
credentials) and passes it through - see src/carriers/tpc.ts in ShipTrack.

DTDC: dtdc.com's public tracking sits behind a captcha. The flow their own
site uses (see src/carriers/dtdc.ts) is:
    GET  /wp-json/custom/v1/generate-captcha     -> encrypted captcha image
    POST /wp-json/custom/v1/captcha/validate     -> single-use track token
    POST /wp-json/custom/v1/tracking/pull-details (token header)
                                                 -> signed payload
    POST https://www.dtdc.com/trackshipment (form field d=<payload>)
                                                 -> server-rendered result
The captcha image is AES-256-GCM encrypted with a key DTDC ships in its own
page JS (the browser needs it to render the image); the relay decrypts it
the same way and OCRs it with ddddocr, retrying with a fresh captcha when
validation fails (a token is single-use, so every lookup solves afresh).
The result HTML is passed back untouched; parsing lives in ShipTrack.

India Post: indiapost.gov.in is a Next.js app whose tracking is a server
action (trackArticleWithCaptcha) gated by an image captcha from
app.indiapost.gov.in/becaptcha. The relay replays the browser's flow:
    GET  /                                     -> session cookies
    action getTrackingToken                    -> short-lived track token
    GET  becaptcha/captcha_generator?captcha_type=image
                                               -> {captcha_id1, content}
    action trackArticleWithCaptcha(token, article, {captchaId, answer})
                                               -> structured JSON
The captcha is OCR'd with ddddocr, retrying with a fresh captcha on
captcha_failed (the answer is case-preserved - the check is case-sensitive
in practice). Unlike DTDC/TPC the upstream already returns clean JSON
(booking_details + tracking_details, newest first), so the relay passes
that JSON object back; mapping to ShipTrack events lives in
src/carriers/indiapost.ts. The server-action IDs are Next.js build hashes
that change on every India Post redeploy, so they are discovered from the
site's JS chunks (cached in-process) with the constants below as fallback.
An unknown article returns success with null booking/tracking details -
ShipTrack reports that as not_found.

Runs on 127.0.0.1:8101 (localhost only). Public exposure is via the existing
cloudflared tunnel: tpc-relay.aswincloud.com -> http://localhost:8101 (the
hostname predates the generalisation and is kept so ShipTrack's deployed
TPC_RELAY_URL keeps working).

Config comes from the service environment (/etc/track-relay.env, mode 600,
root-owned):
    RELAY_SECRET=...          # shared secret; TPC_RELAY_SECRET is also
                              # accepted so the old env file works as-is

TPC is stdlib-only. DTDC additionally needs ddddocr + cryptography, so the
service runs from a venv (see relay/requirements.txt):
    python3 -m venv /opt/track-relay/venv
    /opt/track-relay/venv/bin/pip install -r relay/requirements.txt
DTDC imports them lazily: if they break, TPC keeps working and the DTDC
route answers 503.
"""

import base64
import hmac
import http.cookiejar
import json
import logging
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LISTEN_HOST = "127.0.0.1"
LISTEN_PORT = 8101
UPSTREAM_TIMEOUT = 20          # seconds, per upstream step
MAX_UPSTREAM = 2 * 1024 * 1024  # TPC feeds are KBs; DTDC result pages ~250KB
UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")

ARTICLE_RE = re.compile(r"^[A-Z]{2}[0-9]{9}[A-Z]{2}\Z")

INDIAPOST_BASE = "https://www.indiapost.gov.in"
INDIAPOST_DOMAIN = "indiapost.gov.in"
INDIAPOST_CAPTCHA_URL = "https://app.indiapost.gov.in/becaptcha/captcha_generator?captcha_type=image"
# Next.js server-action IDs as of Dec 2026; _indiapost_action_ids() refreshes
# them from the live JS chunks and only falls back to these.
INDIAPOST_ACTION_TOKEN = "00b4f44fd7cd8e5a9d969100904e4880581555ea21"
INDIAPOST_ACTION_TRACK = "70bc3136e27b6f2d8159c7da34c65ac761901c1b12"
INDIAPOST_MAX_CAPTCHA_ATTEMPTS = 5

PODNO_RE = re.compile(r"^[A-Z0-9]{6,20}\Z")
AWB_RE = re.compile(r"^[A-Z0-9]{8,12}\Z")

TPC_FEED_URL = "https://www.tpcglobe.com/TPCWebService/TrackMobDe.ashx"
TPC_DOMAIN = "tpcglobe.com"

DTDC_BASE = "https://www.dtdc.com"
# AES-256-GCM key for the captcha image, shipped in DTDC's own
# dtdc-captcha-crypto.js - the browser cannot render the captcha without it.
DTDC_CAPTCHA_KEY = base64.b64decode("TlY5pUTfHG1cec/Ei4XNJNQb1tpoTvUx+9lqENUXegY=")
DTDC_MAX_CAPTCHA_ATTEMPTS = 4

log = logging.getLogger("track-relay")
SECRET = b""   # populated in main()

# ddddocr model, loaded once on first DTDC lookup. Classification is
# serialised: the poller may fire several DTDC lookups at once, and one
# model instance is not documented as thread-safe.
_ocr = None
_ocr_lock = threading.Lock()


def get_ocr():
    global _ocr
    with _ocr_lock:
        if _ocr is None:
            import ddddocr  # lazy: a broken DTDC dep must not take TPC down
            _ocr = ddddocr.DdddOcr(show_ad=False)
        return _ocr


def ocr_captcha(png: bytes) -> str:
    ocr = get_ocr()
    with _ocr_lock:
        return ocr.classification(png).strip().upper()


class UpstreamError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def fetch_tpc(podno: str):
    req = urllib.request.Request(
        f"{TPC_FEED_URL}?podno={urllib.parse.quote(podno)}",
        headers={"User-Agent": UA, "Accept": "text/plain, */*"},
    )
    try:
        opener = urllib.request.build_opener(SameSiteRedirects(TPC_DOMAIN))
        with opener.open(req, timeout=UPSTREAM_TIMEOUT) as r:
            body = r.read(MAX_UPSTREAM + 1)
            if len(body) > MAX_UPSTREAM:
                raise UpstreamError(502, "upstream too large\n")
            return r.status, body, r.headers.get("Content-Type", "text/plain; charset=utf-8")
    except UpstreamError:
        raise
    except urllib.error.HTTPError as e:
        log.warning("tpc upstream HTTP %s for %s", e.code, podno)
        raise UpstreamError(502, f"upstream http {e.code}\n")
    except Exception as e:  # timeout, DNS, TLS, connection reset
        log.warning("tpc upstream error for %s: %s", podno, e)
        raise UpstreamError(504, "upstream unreachable\n")


def is_https_url_on(url, domain) -> bool:
    """True for an https URL on `domain` or one of its subdomains."""
    if not isinstance(url, str):
        return False
    try:
        parts = urllib.parse.urlsplit(url)
        host = (parts.hostname or "").lower()
        port = parts.port
    except ValueError:
        return False
    if parts.scheme != "https" or parts.username is not None or parts.password is not None:
        return False
    if port not in (None, 443):
        return False
    return host == domain or host.endswith("." + domain)


def is_dtdc_url(url) -> bool:
    """True for an https URL on dtdc.com or one of its subdomains.

    pull-details answers with the URL the signed payload should be posted to,
    and DTDC may redirect along the way. Both are values the upstream chooses,
    and this process runs inside the operator's own network, so they are
    checked like our own input: the module promise above - "can't be aimed at
    arbitrary URLs" - has to hold for where a response sends us as well.
    """
    return is_https_url_on(url, "dtdc.com")


class SameSiteRedirects(urllib.request.HTTPRedirectHandler):
    """Follow redirects only while they stay on one courier's domain over https.

    Every upstream gets one: a redirect is a URL the upstream chooses, and
    urllib would otherwise follow it anywhere, including to plain http and to
    addresses inside the operator's network.
    """

    def __init__(self, domain):
        self.domain = domain

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not is_https_url_on(newurl, self.domain):
            log.warning("redirect off %s refused: %s", self.domain, urllib.parse.urlsplit(newurl).hostname)
            raise urllib.error.HTTPError(req.full_url, code, f"redirect off {self.domain} refused", headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class DtdcOnlyRedirects(SameSiteRedirects):
    """Follow redirects only while they stay on DTDC over https."""

    def __init__(self):
        super().__init__("dtdc.com")


def _dtdc_request(opener, url, data=None, headers=None, method=None):
    req = urllib.request.Request(
        url,
        data=data,
        headers={"User-Agent": UA, **(headers or {})},
        method=method,
    )
    with opener.open(req, timeout=UPSTREAM_TIMEOUT) as r:
        return r.status, r.read(MAX_UPSTREAM + 1), r.headers.get("Content-Type", "")


def fetch_dtdc(awb: str):
    """Solve DTDC's captcha and return the raw trackshipment result HTML."""
    try:
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        get_ocr()
    except Exception as e:
        log.error("dtdc dependencies unavailable: %s", e)
        raise UpstreamError(503, "dtdc relay not configured\n")

    opener = urllib.request.build_opener(
        urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),
        DtdcOnlyRedirects(),
    )
    token = None
    for attempt in range(1, DTDC_MAX_CAPTCHA_ATTEMPTS + 1):
        try:
            _, body, _ = _dtdc_request(opener, f"{DTDC_BASE}/wp-json/custom/v1/generate-captcha")
            parts = json.loads(base64.b64decode(json.loads(body)["data"]))
            encrypted = base64.b64decode(parts["i"])
            png = AESGCM(DTDC_CAPTCHA_KEY).decrypt(encrypted[:12], encrypted[12:], None)
            guess = ocr_captcha(png)
            if not guess:
                continue
            _, body, _ = _dtdc_request(
                opener,
                f"{DTDC_BASE}/wp-json/custom/v1/captcha/validate",
                data=json.dumps({"captchaKey": parts["k"], "captchaValue": guess}).encode(),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            result = json.loads(body)
        except Exception as e:
            log.warning("dtdc captcha attempt %d error for %s: %s", attempt, awb, e)
            continue
        if result.get("success") and result.get("token"):
            token = result["token"]
            log.info("dtdc captcha solved for %s on attempt %d", awb, attempt)
            break
        log.info("dtdc captcha rejected for %s on attempt %d", awb, attempt)

    if not token:
        raise UpstreamError(502, "dtdc captcha could not be solved\n")

    try:
        _, body, _ = _dtdc_request(
            opener,
            f"{DTDC_BASE}/wp-json/custom/v1/tracking/pull-details",
            data=json.dumps({"trackNumbers": [awb]}).encode(),
            headers={"Content-Type": "application/json", "X-DTDC-Track-Token": token},
            method="POST",
        )
        result = json.loads(body)
        if not result.get("success") or not result.get("redirect") or not result.get("payload"):
            log.warning("dtdc pull-details refused for %s: %s", awb, result.get("errorMessage"))
            raise UpstreamError(502, "dtdc tracking request refused\n")
        if not is_dtdc_url(result["redirect"]):
            log.warning("dtdc pull-details gave an off-site result URL for %s; refusing", awb)
            raise UpstreamError(502, "dtdc tracking request refused\n")
        status, body, ctype = _dtdc_request(
            opener,
            result["redirect"],
            data=urllib.parse.urlencode({"d": result["payload"]}).encode(),
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            method="POST",
        )
    except UpstreamError:
        raise
    except urllib.error.HTTPError as e:
        log.warning("dtdc upstream HTTP %s for %s", e.code, awb)
        raise UpstreamError(502, f"upstream http {e.code}\n")
    except Exception as e:
        log.warning("dtdc upstream error for %s: %s", awb, e)
        raise UpstreamError(504, "upstream unreachable\n")

    if len(body) > MAX_UPSTREAM:
        raise UpstreamError(502, "upstream too large\n")
    return status, body, ctype or "text/html; charset=utf-8"


# --- India Post -----------------------------------------------------------

_action_ids = None
_action_ids_lock = threading.Lock()
# After a discovery that didn't find both IDs, when to look again. Until then
# lookups use the fallbacks without re-reading every JS chunk each time.
_action_ids_retry_at = 0.0
INDIAPOST_DISCOVERY_RETRY = 600  # seconds


def _indiapost_action_ids(opener):
    """Server-action IDs for getTrackingToken / trackArticleWithCaptcha.

    These are Next.js build hashes: they change whenever India Post
    redeploys, so scrape them from the site's JS chunks (looking for the
    createServerReference calls by export name) and cache them for the
    life of the process. Falls back to the hardcoded constants, which are
    kept only for INDIAPOST_DISCOVERY_RETRY: one failed discovery (the
    homepage's occasional 502) used to pin the fallbacks until the service
    was restarted, so tracking stayed broken after India Post's next redeploy.
    """
    global _action_ids, _action_ids_retry_at
    with _action_ids_lock:
        if _action_ids:
            return _action_ids
        ids = {"token": INDIAPOST_ACTION_TOKEN, "track": INDIAPOST_ACTION_TRACK}
        if time.monotonic() < _action_ids_retry_at:
            return ids
        try:
            with opener.open(
                urllib.request.Request(INDIAPOST_BASE + "/", headers={"User-Agent": UA}),
                timeout=UPSTREAM_TIMEOUT,
            ) as r:
                home = r.read(MAX_UPSTREAM).decode("utf-8", "ignore")
            chunks = sorted(set(re.findall(r"/_next/static/chunks/[^\"']+\.js", home)))
            wanted = {
                "token": re.compile(r'"([0-9a-f]{32,})"[^;]{0,120}?"getTrackingToken"'),
                "track": re.compile(r'"([0-9a-f]{32,})"[^;]{0,120}?"trackArticleWithCaptcha"'),
            }
            found = set()
            for chunk in chunks:
                if len(found) == len(wanted):
                    break
                try:
                    with opener.open(
                        urllib.request.Request(
                            INDIAPOST_BASE + chunk,
                            headers={"User-Agent": UA, "Referer": INDIAPOST_BASE + "/"},
                        ),
                        timeout=UPSTREAM_TIMEOUT,
                    ) as r:
                        js = r.read(MAX_UPSTREAM).decode("utf-8", "ignore")
                except Exception:
                    continue
                for key, pattern in wanted.items():
                    m = pattern.search(js)
                    if m:
                        ids[key] = m.group(1)
                        found.add(key)
            log.info("indiapost action ids: token=%s track=%s", ids["token"][:8], ids["track"][:8])
            if len(found) == len(wanted):
                _action_ids = ids
        except Exception as e:
            log.warning("indiapost action id discovery failed (%s); using fallbacks", e)
        if _action_ids is None:
            _action_ids_retry_at = time.monotonic() + INDIAPOST_DISCOVERY_RETRY
        return ids


def _indiapost_action(opener, action_id, args):
    headers = {
        "User-Agent": UA,
        "Next-Action": action_id,
        "RSC": "1",
        "Next-Router-State-Tree": (
            "%5B%22%22%2C%7B%22children%22%3A%5B%22__DEFAULT__%22%2C%7B%7D%5D%7D"
            "%2Cnull%2Cnull%2Ctrue%5D"
        ),
        "Content-Type": "text/plain;charset=UTF-8",
        "Referer": INDIAPOST_BASE + "/",
    }
    req = urllib.request.Request(
        INDIAPOST_BASE + "/",
        data=json.dumps(args).encode(),
        headers=headers,
        method="POST",
    )
    with opener.open(req, timeout=UPSTREAM_TIMEOUT) as r:
        return r.read(MAX_UPSTREAM).decode("utf-8", "ignore")


def _flight_chunk(text, index):
    """Pull one `N:{...}` / `N:"..."` value out of an RSC flight response."""
    m = re.search(rf"^{index}:(\{{.*\}}|\"[^\"]*\")$", text, re.M)
    if not m:
        return None
    try:
        return json.loads(m.group(1))
    except Exception:
        return None


def fetch_indiapost(article: str):
    """Solve India Post's captcha and return its tracking JSON object."""
    try:
        get_ocr()
    except Exception as e:
        log.error("indiapost dependencies unavailable: %s", e)
        raise UpstreamError(503, "indiapost relay not configured\n")

    opener = urllib.request.build_opener(
        urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),
        SameSiteRedirects(INDIAPOST_DOMAIN),
    )
    # The captcha host is fetched without the session's cookies, as before.
    captcha_opener = urllib.request.build_opener(SameSiteRedirects(INDIAPOST_DOMAIN))
    try:
        # Session cookies first; the odd 502 from India Post's WAF is
        # transient, so retry the token step a few times.
        token = None
        ids = None
        for _ in range(3):
            try:
                with opener.open(
                    urllib.request.Request(INDIAPOST_BASE + "/", headers={"User-Agent": UA}),
                    timeout=UPSTREAM_TIMEOUT,
                ) as r:
                    r.read(MAX_UPSTREAM)
                if ids is None:
                    ids = _indiapost_action_ids(opener)
                token = _flight_chunk(_indiapost_action(opener, ids["token"], []), 1)
                if isinstance(token, str) and token:
                    break
            except Exception as e:
                log.warning("indiapost token attempt failed for %s: %s", article, e)
                token = None
        if not token:
            raise UpstreamError(504, "indiapost unreachable\n")

        for attempt in range(1, INDIAPOST_MAX_CAPTCHA_ATTEMPTS + 1):
            req = urllib.request.Request(INDIAPOST_CAPTCHA_URL, headers={"User-Agent": UA})
            with captcha_opener.open(req, timeout=UPSTREAM_TIMEOUT) as r:
                cap = json.load(r)
            png = base64.b64decode(cap["content"].split(",", 1)[1])
            guess = ocr_captcha(png)
            if not guess:
                continue
            text = _indiapost_action(
                opener,
                ids["track"],
                [token, article, {"captchaId": cap["captcha_id1"], "answer": guess}],
            )
            result = _flight_chunk(text, 1)
            if not isinstance(result, dict):
                log.warning("indiapost unparsed response for %s on attempt %d", article, attempt)
                continue
            if result.get("success") and isinstance(result.get("data"), dict):
                log.info("indiapost captcha solved for %s on attempt %d", article, attempt)
                body = json.dumps(result["data"]).encode()
                return 200, body, "application/json; charset=utf-8"
            error = result.get("error") or ""
            log.info("indiapost attempt %d for %s rejected: %s", attempt, article, error or result.get("message"))
            if error == "session_expired":
                # Refresh the token once and keep solving with the new one.
                token = _flight_chunk(_indiapost_action(opener, ids["token"], []), 1)
                if not isinstance(token, str) or not token:
                    raise UpstreamError(504, "indiapost unreachable\n")
            elif error not in ("captcha_failed", "captcha_required"):
                raise UpstreamError(502, "indiapost tracking request refused\n")
        raise UpstreamError(502, "indiapost captcha could not be solved\n")
    except UpstreamError:
        raise
    except urllib.error.HTTPError as e:
        log.warning("indiapost upstream HTTP %s for %s", e.code, article)
        raise UpstreamError(502, f"upstream http {e.code}\n")
    except Exception as e:
        log.warning("indiapost upstream error for %s: %s", article, e)
        raise UpstreamError(504, "upstream unreachable\n")


class Handler(BaseHTTPRequestHandler):
    server_version = "track-relay"
    sys_version = ""

    def log_message(self, fmt, *args):  # route http.server logs through logging
        log.info("%s %s", self.address_string(), fmt % args)

    def _send(self, status, body, ctype="text/plain; charset=utf-8"):
        data = body if isinstance(body, bytes) else body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _authorised(self):
        given = self.headers.get("X-Relay-Secret", "").encode("utf-8")
        return bool(SECRET) and hmac.compare_digest(given, SECRET)

    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        if url.path == "/healthz":
            return self._send(200, "ok\n")
        if url.path not in ("/track", "/tpc/track", "/dtdc/track", "/indiapost/track"):
            return self._send(404, "not found\n")
        if not self._authorised():
            return self._send(401, "unauthorized\n")

        query = urllib.parse.parse_qs(url.query)
        try:
            if url.path == "/indiapost/track":
                article = (query.get("article") or [""])[0].strip().upper()
                if not ARTICLE_RE.match(article) or article.startswith("WT"):
                    return self._send(400, "bad article\n")
                status, body, ctype = fetch_indiapost(article)
            elif url.path == "/dtdc/track":
                awb = (query.get("awb") or [""])[0].strip().upper()
                if not AWB_RE.match(awb):
                    return self._send(400, "bad awb\n")
                status, body, ctype = fetch_dtdc(awb)
            else:  # TPC: /tpc/track, plus the original tpc-relay route
                podno = (query.get("podno") or [""])[0].strip().upper()
                if not PODNO_RE.match(podno):
                    return self._send(400, "bad podno\n")
                status, body, ctype = fetch_tpc(podno)
        except UpstreamError as e:
            return self._send(e.status, e.message)
        return self._send(status, body, ctype)

    def do_POST(self):
        self._send(405, "method not allowed\n")

    do_PUT = do_DELETE = do_PATCH = do_POST


def main():
    global SECRET
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s", stream=sys.stdout)
    secret = (os.environ.get("RELAY_SECRET") or os.environ.get("TPC_RELAY_SECRET") or "").strip()
    if len(secret) < 32:
        log.error("RELAY_SECRET (or legacy TPC_RELAY_SECRET) missing or shorter than 32 chars")
        sys.exit(1)
    SECRET = secret.encode("utf-8")
    srv = ThreadingHTTPServer((LISTEN_HOST, LISTEN_PORT), Handler)
    log.info("listening on %s:%d", LISTEN_HOST, LISTEN_PORT)
    srv.serve_forever()


if __name__ == "__main__":
    main()
