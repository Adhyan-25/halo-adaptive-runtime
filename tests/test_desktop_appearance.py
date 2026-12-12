import ctypes
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from types import SimpleNamespace
from unittest.mock import Mock, patch

import app
import desktop
import unittest


def test_native_caption():
    """Windows 11 receives only the supplied HWND, caption and caption-text attributes."""
    callback = Mock(return_value=0)
    arguments = []
    def read(hwnd, attribute, pointer, size):
        arguments.append((hwnd, attribute, ctypes.cast(pointer, ctypes.POINTER(ctypes.c_uint32)).contents.value, size))
        return 0
    callback.side_effect = read
    window = SimpleNamespace(native=SimpleNamespace(IsHandleCreated=True, IsDisposed=False, Handle=SimpleNamespace(ToInt64=lambda: 234)))
    linux_safe_dwm = SimpleNamespace(dwmapi=SimpleNamespace(DwmSetWindowAttribute=callback))
    with patch.object(desktop.sys, "platform", "win32"), patch.object(
        desktop.sys, "getwindowsversion", return_value=SimpleNamespace(build=22621), create=True
    ), patch.object(ctypes, "windll", linux_safe_dwm, create=True), patch.object(
        desktop, "_high_contrast_enabled", side_effect=[False, True]
    ):
        assert desktop.sync_window_caption(window, "dark")
        assert desktop.sync_window_caption(window, "light")
        assert desktop.sync_window_caption(window, "dark")  # forced contrast restores defaults
    assert arguments == [
        (234, 35, 0x001B1C1C, 4), (234, 36, 0x00F1F5F6, 4),
        (234, 35, 0xFFFFFFFF, 4), (234, 36, 0xFFFFFFFF, 4),
        (234, 35, 0xFFFFFFFF, 4), (234, 36, 0xFFFFFFFF, 4),
    ]


class AppearanceTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        with patch.object(app, "DATA", Path(folder.name)), patch.object(app, "discover_local_model"):
            self.server = app.create_server(0)
        self.addCleanup(self.server.server_close)
        Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.shutdown)

    def test_window_caption_only_for_supported_windows(self):
        test_native_caption()
        with patch.object(desktop.sys, "platform", "win32"), patch.object(
            desktop.sys, "getwindowsversion", return_value=SimpleNamespace(build=19045), create=True
        ):
            self.assertFalse(desktop.sync_window_caption(None, "dark"))

    def test_does_not_touch_handle_before_creation_or_after_disposal(self):
        class Native:
            @property
            def Handle(self):
                raise AssertionError("Accessing Handle must not create a Windows handle")
        with patch.object(desktop.sys, "platform", "win32"), patch.object(
            desktop.sys, "getwindowsversion", return_value=SimpleNamespace(build=22621), create=True
        ):
            window = Native()
            window.IsDisposed, window.IsHandleCreated = False, False
            self.assertFalse(desktop.sync_window_caption(SimpleNamespace(native=window), "dark"))
            window.IsDisposed, window.IsHandleCreated = True, True
            self.assertFalse(desktop.sync_window_caption(SimpleNamespace(native=window), "dark"))

    def test_caption_endpoint_accepts_only_local_desktop_theme(self):
        from http.client import HTTPConnection
        callback = Mock(return_value=True)
        self.server.desktop_appearance = callback
        path = "/api/desktop-appearance"
        origin = f"http://127.0.0.1:{self.server.server_port}"

        def post(body, source):
            client = HTTPConnection("127.0.0.1", self.server.server_port)
            try:
                client.request("POST", path, json.dumps(body), {"Origin": source, "Content-Type": "application/json"})
                response = client.getresponse()
                return response.status, json.loads(response.read())
            finally:
                client.close()

        self.assertEqual(post({"theme": "dark"}, origin)[0], 404)
        self.server.desktop = True
        self.assertEqual(post({"theme": "dark"}, "https://bad.example")[0], 403)
        self.assertEqual(post({"theme": "arbitrary"}, origin)[0], 400)
        self.assertEqual(post({"theme": "dark", "handle": 42}, origin)[0], 400)
        callback.assert_not_called()
        self.assertEqual(post({"theme": "dark"}, origin), (200, {"applied": True}))
        callback.assert_called_once_with("dark")
