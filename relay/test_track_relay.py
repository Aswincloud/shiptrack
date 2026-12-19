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


class InputFormats(unittest.TestCase):
    def test_tracking_number_patterns_are_anchored(self):
        self.assertTrue(relay.AWB_RE.match("7X102384333"))
        self.assertFalse(relay.AWB_RE.match("7X102384333/../x"))
        self.assertFalse(relay.AWB_RE.match("7X1023843\n"))
        self.assertTrue(relay.PODNO_RE.match("PON7003911"))
        self.assertFalse(relay.PODNO_RE.match("PON7003911&x=1"))


if __name__ == "__main__":
    unittest.main()
