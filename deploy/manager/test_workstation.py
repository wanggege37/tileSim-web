"""Isolated policy tests. Never sends credentials or requests to a running server."""
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import control


class WorkstationLogin(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root/"accounts.json").write_text('{"viewer":{"salt":"00","hash":"00"}}')
        with patch.object(control, "ROOT", self.root):
            import dashboard
        self.dashboard = dashboard
        self.flag = self.root/"workstation-ip"
        for mock in [patch.object(control, "ROOT", self.root), patch.object(dashboard, "ROOT", self.root),
                     patch.object(dashboard, "accounts", {"viewer":{"salt":"00","hash":"00"}}),
                     patch.object(dashboard.hashlib, "pbkdf2_hmac", return_value=b"\xff"),
                     patch.object(dashboard,"db"), patch.object(dashboard,"audit")]:
            mock.start()
            self.addCleanup(mock.stop)
        dashboard.attempts.clear()
        dashboard.sessions.clear()

    def test_only_relay_peer_is_exempt_and_still_requires_credentials(self):
        d = self.dashboard
        ip = "192.168.1.2"
        self.flag.write_text(ip)
        for _ in range(10):
            self.assertIsNone(d.login(ip,"viewer","wrong"))
        self.assertFalse(d.sessions)
        self.assertNotIn(ip,d.attempts)
        with patch.object(d.hashlib,"pbkdf2_hmac",return_value=b"\0"):
            token = d.login(ip,"viewer","right")
            self.assertEqual(d.sessions[token][0],"viewer")
        for _ in range(8):
            self.assertIsNone(d.login("192.168.1.3","viewer","wrong"))
        with self.assertRaises(d.LoginThrottled):
            d.login("192.168.1.3","viewer","wrong")

    def test_ssh_address_change_and_opt_out(self):
        with patch.dict(os.environ,SSH_CONNECTION="192.168.1.2 55555 10.0.0.1 22"):
            control.remember_workstation()
            self.assertFalse(self.flag.exists())
            self.flag.write_text("192.168.1.1")
            control.remember_workstation()
            self.assertFalse(self.dashboard.is_workstation("192.168.1.1"))
            self.assertTrue(self.dashboard.is_workstation("192.168.1.2"))
        self.flag.unlink()
        self.assertFalse(self.dashboard.is_workstation("192.168.1.2"))


if __name__ == "__main__":
    unittest.main()
