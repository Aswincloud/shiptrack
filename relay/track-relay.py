#!/usr/bin/env python3
"""
track-relay.py - general tracking relay for ShipTrack (India egress).

One small service on the operator's home server replacing the old
tpc-relay: several Indian couriers only answer (or only answer usefully)
from Indian ISP networks, while ShipTrack itself runs on Cloudflare. This
relay makes those upstream requests from here and passes the upstream body
straight back. It is deliberately NOT a general proxy:

  - two carriers, hardcoded upstreams; only the tracking number varies:
        GET /tpc/track?podno=<consignment>   (legacy alias: GET /track?podno=)
        GET /dtdc/track?awb=<AWB>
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

PODNO_RE = re.compile(r"^[A-Z0-9]{6,20}\Z")
AWB_RE = re.compile(r"^[A-Z0-9]{8,12}\Z")

TPC_FEED_URL = "https://www.tpcglobe.com/TPCWebService/TrackMobDe.ashx"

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
        with urllib.request.urlopen(req, timeout=UPSTREAM_TIMEOUT) as r:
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


def is_dtdc_url(url) -> bool:
    """True for an https URL on dtdc.com or one of its subdomains.

    pull-details answers with the URL the signed payload should be posted to,
    and DTDC may redirect along the way. Both are values the upstream chooses,
    and this process runs inside the operator's own network, so they are
    checked like our own input: the module promise above - "can't be aimed at
    arbitrary URLs" - has to hold for where a response sends us as well.
    """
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
    return host == "dtdc.com" or host.endswith(".dtdc.com")


class DtdcOnlyRedirects(urllib.request.HTTPRedirectHandler):
    """Follow redirects only while they stay on DTDC over https."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not is_dtdc_url(newurl):
            log.warning("dtdc redirect off-site refused: %s", urllib.parse.urlsplit(newurl).hostname)
            raise urllib.error.HTTPError(req.full_url, code, "redirect off dtdc.com refused", headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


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
        if url.path not in ("/track", "/tpc/track", "/dtdc/track"):
            return self._send(404, "not found\n")
        if not self._authorised():
            return self._send(401, "unauthorized\n")

        query = urllib.parse.parse_qs(url.query)
        try:
            if url.path == "/dtdc/track":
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
