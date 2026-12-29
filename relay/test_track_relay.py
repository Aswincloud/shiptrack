#!/usr/bin/env python3
"""Offline checks for track-relay.py. Stdlib only; nothing here opens a socket.

    python3 relay/test_track_relay.py
"""

import importlib.util
import pathlib
import unittest
import urllib.error
import urllib.request

_spec = importlib.util.spec_from_file_location(
    "track_relay", pathlib.Path(__file__).with_name("track-relay.py")
)
relay = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(relay)


class DtdcUrlCheck(unittest.TestCase):
    def test_accepts_dtdc_over_https(self):
        for url in (
            "https://www.dtdc.com/trackshipment",
            "https://dtdc.com/trackshipment",
            "https://tracking.dtdc.com/x?y=1",
            "https://WWW.DTDC.COM:443/trackshipment",
        ):
            self.assertTrue(relay.is_dtdc_url(url), url)

    def test_refuses_everything_else(self):
        for url in (
            "http://www.dtdc.com/trackshipment",      # not https
            "https://www.dtdc.com:8443/x",            # odd port
            "https://www.dtdc.com.example.org/x",     # suffix trick
            "https://notdtdc.com/x",                  # no dot before the name
            "https://example.org/?h=www.dtdc.com",    # name only in the query
            "https://www.dtdc.com@example.org/x",     # userinfo trick
            "https://user:pw@www.dtdc.com/x",         # credentials in the URL
            "https://127.0.0.1/x",
            "https://[::1]/x",
            "https://www.dtdc.com:notaport/x",
            "file:///etc/hostname",
            "ftp://www.dtdc.com/x",
            "//www.dtdc.com/x",
            "/trackshipment",
            "",
            None,
            42,
        ):
            self.assertFalse(relay.is_dtdc_url(url), repr(url))


class RedirectHandler(unittest.TestCase):
    def _redirect(self, newurl):
        req = urllib.request.Request("https://www.dtdc.com/trackshipment")
        return relay.DtdcOnlyRedirects().redirect_request(req, None, 302, "Found", {}, newurl)

    def test_follows_a_redirect_that_stays_on_dtdc(self):
        self.assertEqual(self._redirect("https://www.dtdc.com/result").full_url, "https://www.dtdc.com/result")

    def test_refuses_a_redirect_that_leaves_dtdc(self):
        for newurl in ("http://192.168.1.1/", "https://example.org/", "http://www.dtdc.com/result"):
            with self.assertRaises(urllib.error.HTTPError, msg=newurl):
                self._redirect(newurl)


class OtherUpstreamRedirects(unittest.TestCase):
    """TPC and India Post redirects are held to their own domain as well."""

    def _redirect(self, domain, newurl):
        req = urllib.request.Request(f"https://www.{domain}/")
        return relay.SameSiteRedirects(domain).redirect_request(req, None, 302, "Found", {}, newurl)

    def test_follows_redirects_within_the_courier(self):
        for domain, newurl in (
            (relay.TPC_DOMAIN, "https://www.tpcglobe.com/other"),
            (relay.INDIAPOST_DOMAIN, "https://app.indiapost.gov.in/x"),
            (relay.INDIAPOST_DOMAIN, "https://indiapost.gov.in/"),
        ):
            self.assertEqual(self._redirect(domain, newurl).full_url, newurl)

    def test_refuses_redirects_elsewhere(self):
        for domain in (relay.TPC_DOMAIN, relay.INDIAPOST_DOMAIN):
            for newurl in (
                "http://127.0.0.1:8080/admin",
                "http://192.168.1.1/",
                "https://example.org/",
                f"http://www.{domain}/",                # downgrade to http
                f"https://www.{domain}.example.org/",   # suffix trick
                "https://www.dtdc.com/",                # another courier's site
            ):
                with self.assertRaises(urllib.error.HTTPError, msg=newurl):
                    self._redirect(domain, newurl)

    def test_base_urls_are_on_their_own_domain(self):
        self.assertTrue(relay.is_https_url_on(relay.TPC_FEED_URL, relay.TPC_DOMAIN))
        self.assertTrue(relay.is_https_url_on(relay.INDIAPOST_BASE, relay.INDIAPOST_DOMAIN))
        self.assertTrue(relay.is_https_url_on(relay.INDIAPOST_CAPTCHA_URL, relay.INDIAPOST_DOMAIN))


class _Reply:
    def __init__(self, body):
        self.body = body

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self, _n=-1):
        return self.body


class _Site:
    """Stands in for the opener: serves a homepage and its JS chunks, or fails."""

    def __init__(self, pages):
        self.pages = pages
        self.calls = 0

    def open(self, req, timeout=None):
        self.calls += 1
        if self.pages is None:
            raise urllib.error.URLError("502")
        return _Reply(self.pages[req.full_url].encode())


class IndiaPostActionIds(unittest.TestCase):
    HOME = relay.INDIAPOST_BASE + "/"
    CHUNK = "/_next/static/chunks/app.js"
    LIVE = {"token": "a" * 40, "track": "b" * 40}

    def setUp(self):
        relay._action_ids = None
        relay._action_ids_retry_at = 0.0

    tearDown = setUp

    def _working_site(self):
        js = f'x("{self.LIVE["token"]}",y,"getTrackingToken");x("{self.LIVE["track"]}",y,"trackArticleWithCaptcha");'
        return _Site({self.HOME: f'<script src="{self.CHUNK}"></script>', relay.INDIAPOST_BASE + self.CHUNK: js})

    def test_discovered_ids_are_kept(self):
        site = self._working_site()
        self.assertEqual(relay._indiapost_action_ids(site), self.LIVE)
        calls = site.calls
        self.assertEqual(relay._indiapost_action_ids(site), self.LIVE)
        self.assertEqual(site.calls, calls)

    def test_a_failed_discovery_is_not_kept_for_good(self):
        down = _Site(None)
        fallback = {"token": relay.INDIAPOST_ACTION_TOKEN, "track": relay.INDIAPOST_ACTION_TRACK}
        self.assertEqual(relay._indiapost_action_ids(down), fallback)
        # Straight away: the fallbacks again, without asking the site again.
        self.assertEqual(relay._indiapost_action_ids(down), fallback)
        self.assertEqual(down.calls, 1)
        # Once the wait is over, the live IDs are found.
        relay._action_ids_retry_at = 0.0
        self.assertEqual(relay._indiapost_action_ids(self._working_site()), self.LIVE)


class InputFormats(unittest.TestCase):
    def test_tracking_number_patterns_are_anchored(self):
        self.assertTrue(relay.AWB_RE.match("7X102384333"))
        self.assertFalse(relay.AWB_RE.match("7X102384333/../x"))
        self.assertFalse(relay.AWB_RE.match("7X1023843\n"))
        self.assertTrue(relay.PODNO_RE.match("PON7003911"))
        self.assertFalse(relay.PODNO_RE.match("PON7003911&x=1"))


if __name__ == "__main__":
    unittest.main()
