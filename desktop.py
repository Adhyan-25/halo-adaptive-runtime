"""Native Windows entry point, also used by the packaged HALO.exe."""
import ctypes
from ctypes import wintypes
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import shutil
import sys
import threading
import webbrowser

from app_version import VERSION
from desktop_updates import UpdateManager, apply_update


DESKTOP_PORT = 18765
APP_DIRECTORY = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "Relay"
HELP_ORIGIN = "https://halo-ai-gateway.vercel.app"


def _high_contrast_enabled():
    class HighContrast(ctypes.Structure):
        _fields_ = [("size", ctypes.c_uint32), ("flags", ctypes.c_uint32), ("scheme", ctypes.c_void_p)]

    info = HighContrast(size=ctypes.sizeof(HighContrast))
    result = ctypes.windll.user32.SystemParametersInfoW(0x0042, info.size, ctypes.byref(info), 0)
    # If accessibility settings cannot be read, keep Windows in control.
    return not result or bool(info.flags & 1)


def sync_window_caption(window, theme):
    """Use Windows 11 per-window caption colors without changing system settings."""
    if sys.platform != "win32" or sys.getwindowsversion().build < 22000:
        return False
    try:
        native = window.native
        # Never cause WinForms to create a handle on the HTTP request thread.
        if native is None or native.IsDisposed or not native.IsHandleCreated:
            return False
        handle = native.Handle.ToInt64()
        if not handle:
            return False
        set_attribute = ctypes.windll.dwmapi.DwmSetWindowAttribute
        set_attribute.argtypes = [wintypes.HWND, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_uint32]
        set_attribute.restype = ctypes.c_int32
        default = 0xFFFFFFFF
        colors = (default, default)
        if theme == "dark" and not _high_contrast_enabled():
            # COLORREF is 0x00BBGGRR; match web/dark-theme.css paper and ink.
            colors = (0x001B1C1C, 0x00F1F5F6)

        def apply(values):
            results = []
            for attribute, color in zip((35, 36), values):  # caption, caption text
                value = ctypes.c_uint32(color)
                results.append(set_attribute(handle, attribute, ctypes.byref(value), ctypes.sizeof(value)))
            return results == [0, 0]

        if apply(colors):
            return True
        if colors != (default, default):
            apply((default, default))
    except (AttributeError, OSError, RuntimeError, ValueError):
        # Keep the system title bar if the WebView handle or DWM is unavailable.
        pass
    return False


def configure_logging():
    APP_DIRECTORY.mkdir(parents=True, exist_ok=True)
    handler = RotatingFileHandler(
        APP_DIRECTORY / "desktop.log", maxBytes=500000, backupCount=2, encoding="utf-8"
    )
    logging.basicConfig(
        level=logging.WARNING,
        handlers=[handler],
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )


def acquire_instance():
    """Keep one desktop process so its browser profile cannot be opened twice."""
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
    kernel.CreateMutexW.restype = ctypes.c_void_p
    handle = kernel.CreateMutexW(None, False, "Local\\Relay.Desktop")
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    if ctypes.get_last_error() == 183:
        kernel.CloseHandle.argtypes = [ctypes.c_void_p]
        kernel.CloseHandle(handle)
        user = ctypes.windll.user32
        user.FindWindowW.argtypes = [ctypes.c_wchar_p, ctypes.c_wchar_p]
        user.FindWindowW.restype = ctypes.c_void_p
        window = user.FindWindowW(None, "HALO")
        if window:
            user.ShowWindow.argtypes = [ctypes.c_void_p, ctypes.c_int]
            user.SetForegroundWindow.argtypes = [ctypes.c_void_p]
            user.ShowWindow(window, 9)
            user.SetForegroundWindow(window)
        return None
    return handle


def prepare_help():
    """Keep help available in a browser even if WebView2 cannot start."""
    help_directory = APP_DIRECTORY / "Help"
    try:
        help_directory.mkdir(parents=True, exist_ok=True)
        web = Path(__file__).resolve().parent / "web"
        for name in ("guide.css", "guide.js", "home.css", "dark-theme.css", "theme.js", "theme-init.js",
                     "halo-brand.css", "halo-favicon.svg", "halo-logo.svg", "halo-wordmark.svg",
                     "minimal.css", "motion-polish.css", "scroll-reveal.js"):
            shutil.copyfile(web / name, help_directory / name)
        guide = (web / "guide.html").read_text(encoding="utf-8")
        # The persistent copy remains readable after the one-file bundle exits.
        # Its navigation should open the hosted app, rather than a file directory.
        for route in ("/", "/workbench", "/why-halo", "/account", "/admin"):
            guide = guide.replace(f'href="{route}"', f'href="{HELP_ORIGIN}{route}"')
        guide = guide.replace('href="/guide"', 'href="./guide.html"')
        (help_directory / "guide.html").write_text(guide, encoding="utf-8")
        return (help_directory / "guide.html").as_uri()
    except OSError:
        logging.exception("Could not prepare offline help")
        return f"{HELP_ORIGIN}/guide"


def offer_help(message, help_url):
    if ctypes.windll.user32.MessageBoxW(None, message + "\n\nOpen the setup guide?", "HALO", 0x24) == 6:
        webbrowser.open(help_url)


def window_geometry():
    """Fit the first window inside the usable desktop, including small displays."""
    area = wintypes.RECT()
    if not ctypes.windll.user32.SystemParametersInfoW(48, 0, ctypes.byref(area), 0):
        return {"width": 1000, "height": 640, "min_size": (700, 560)}
    available_width = area.right - area.left
    available_height = area.bottom - area.top
    width = min(1120, max(320, available_width - 48))
    height = min(820, max(320, available_height - 48))
    return {
        "width": width,
        "height": height,
        "x": area.left + (available_width - width) // 2,
        "y": area.top + (available_height - height) // 2,
        "min_size": (min(700, width), min(560, height)),
    }


def main():
    if sys.platform != "win32":
        raise RuntimeError("This launcher supports Windows. Use app.py on other platforms.")
    if len(sys.argv) == 3 and sys.argv[1] == "--apply-update":
        configure_logging()
        apply_update(sys.argv[2])
        return
    configure_logging()
    instance = None
    server = None
    server_thread = None
    help_url = "https://relay-adaptive-runtime.vercel.app/guide"
    try:
        instance = acquire_instance()
        if instance is None:
            return
        help_url = prepare_help()
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("Relay.Desktop")
        import webview
        from app import create_server

        server = create_server(DESKTOP_PORT)
        server.desktop = True
        server_thread = threading.Thread(
            target=server.serve_forever, name="HALO HTTP", daemon=True
        )
        server_thread.start()
        webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True
        window = webview.create_window(
            "HALO",
            f"http://127.0.0.1:{DESKTOP_PORT}/",
            background_color="#fcfbf9",
            text_select=True,
            **window_geometry(),
        )
        server.desktop_appearance = lambda theme: sync_window_caption(window, theme)
        server.updater = UpdateManager(
            VERSION, sys.executable if getattr(sys, "frozen", False) else None,
            APP_DIRECTORY / "Updates", window.destroy,
        )
        server.updater.check()
        webview.start(
            gui="edgechromium",
            private_mode=False,
            storage_path=str(APP_DIRECTORY / "WebView"),
        )
    except OSError as exc:
        logging.exception("Desktop startup failed")
        if getattr(exc, "winerror", None) == 10048:
            offer_help(
                "HALO cannot start because port 18765 is already in use. "
                "Close the app using that port and try again.", help_url
            )
        else:
            offer_help("HALO could not start. Details are in " + str(APP_DIRECTORY / "desktop.log"), help_url)
    except Exception:
        logging.exception("Desktop startup failed")
        message = (
            "HALO could not open its window. Check that Microsoft Edge WebView2 "
            "is installed. The guide includes graphical and command-line setup "
            "and troubleshooting. Details are in " + str(APP_DIRECTORY / "desktop.log")
        )
        offer_help(message, help_url)
    finally:
        if server is not None:
            if server_thread is not None:
                server.shutdown()
                server_thread.join(timeout=3)
            server.server_close()
        if instance is not None:
            kernel = ctypes.WinDLL("kernel32")
            kernel.CloseHandle.argtypes = [ctypes.c_void_p]
            kernel.CloseHandle(instance)


if __name__ == "__main__":
    main()
