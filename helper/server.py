"""Serves the app on this PC and passes rides and workouts to intervals.icu and Garmin.

Listens on localhost only. Keys and logins live in ~/.auuki-local, never in the browser.
"""

import base64
import json
import re
import sys
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import requests

PORT = 8765
APP_DIR = Path(__file__).resolve().parent.parent / "src"
DATA_DIR = Path.home() / ".auuki-local"
CONFIG_FILE = DATA_DIR / "config.json"
GARMIN_TOKENS = DATA_DIR / "garmin"
RIDES_DIR = Path.home() / "AuukiRides"
INTERVALS_API = "https://intervals.icu/api/v1/athlete/0"
RIDE_TYPES = {"Ride", "VirtualRide"}
MAX_BODY = 50_000_000


class HelperError(Exception):
    """A problem worth showing to the rider, in plain words."""


def load_config():
    if CONFIG_FILE.exists():
        return json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
    return {}


def status():
    config = load_config()
    return {
        "online": True,
        "intervals": bool(config.get("intervals_key")),
        "garmin": GARMIN_TOKENS.exists(),
        "autoUpload": config.get("auto_upload", []),
    }


# intervals.icu


def intervals(method, path, key=None, **kwargs):
    key = key or load_config().get("intervals_key")
    if not key:
        raise HelperError("intervals.icu is not set up. Run setup.bat.")
    try:
        response = requests.request(
            method, INTERVALS_API + path, auth=("API_KEY", key), timeout=60, **kwargs
        )
    except requests.RequestException as error:
        raise HelperError("intervals.icu cannot be reached.") from error
    if response.status_code in (401, 403):
        raise HelperError("intervals.icu refused the API key. Run setup.bat.")
    if not response.ok:
        raise HelperError(f"intervals.icu answered with error {response.status_code}.")
    return response.json()


def ascii_xml(encoded):
    """The app reads the workout byte by byte, which garbles umlauts. Escape them."""
    text = base64.b64decode(encoded).decode("utf-8")
    return base64.b64encode(text.encode("ascii", "xmlcharrefreplace")).decode()


def planned_workouts(oldest, newest):
    events = intervals(
        "GET",
        "/events",
        params={"oldest": oldest, "newest": newest, "category": "WORKOUT", "ext": "zwo"},
    )
    workouts = []
    for event in events:
        if event.get("type") in RIDE_TYPES and event.get("workout_file_base64"):
            event["workout_file_base64"] = ascii_xml(event["workout_file_base64"])
            workouts.append(event)
    return workouts


# Rides


def save_ride(data, ride_id, timestamp):
    if data[8:12] != b".FIT":
        raise HelperError("That is not a ride file.")
    RIDES_DIR.mkdir(parents=True, exist_ok=True)
    when = datetime.fromtimestamp(int(timestamp) / 1000)
    short_id = re.sub(r"[^A-Za-z0-9]", "", ride_id)[:8]
    path = RIDES_DIR / f"ride-{when:%Y-%m-%d-%H%M}-{short_id}.fit"
    path.write_bytes(data)
    return path


def upload_intervals(path, name):
    with path.open("rb") as file:
        intervals("POST", "/activities", params={"name": name}, files={"file": (path.name, file)})


def upload_garmin(path, _name):
    if not GARMIN_TOKENS.exists():
        raise HelperError("Garmin is not set up. Run setup.bat.")
    try:
        from garminconnect import Garmin

        garmin = Garmin()
        garmin.login(str(GARMIN_TOKENS))
        garmin.upload_activity(str(path))
    except Exception as error:  # unofficial library, anything can break
        if "409" in str(error):  # Garmin already has this ride
            return
        print("Garmin upload failed:", repr(error), file=sys.stderr)
        raise HelperError(
            f"The file is safe: {path}. Import it at connect.garmin.com, "
            "and run setup.bat if this keeps happening."
        ) from error


UPLOADS = {
    "local": lambda path, name: None,
    "intervals": upload_intervals,
    "garmin": upload_garmin,
}


class Handler(SimpleHTTPRequestHandler):
    # Windows can have .js registered as text/plain, browsers then refuse modules
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
        ".webmanifest": "application/manifest+json",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(APP_DIR), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, format, *args):
        if "/api/" in str(args[0]):
            super().log_message(format, *args)

    def is_own_page(self):
        """Other websites must not be able to use the helper through the browser."""
        hosts = {f"localhost:{self.server.server_port}", f"127.0.0.1:{self.server.server_port}"}
        origin = self.headers.get("Origin")
        return self.headers.get("Host") in hosts and (
            origin is None or origin in {f"http://{host}" for host in hosts}
        )

    def reply(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if not self.is_own_page():
            return self.reply(403, {"error": "Not allowed."})
        if urlsplit(self.path).path == "/api/helper/status":
            return self.reply(200, status())
        return super().do_GET()

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        if not self.is_own_page() or length > MAX_BODY:
            self.close_connection = True
            return self.reply(403, {"error": "Not allowed."})
        body = self.rfile.read(length)
        url = urlsplit(self.path)
        query = {key: values[0] for key, values in parse_qs(url.query).items()}
        try:
            self.reply(200, self.route(url.path, query, body))
        except HelperError as error:
            self.reply(502, {"error": str(error)})
        except (KeyError, ValueError) as error:
            self.reply(400, {"error": f"Bad request: {error}"})

    def route(self, path, query, body):
        if path == "/api/rpc":  # the app asks which services are connected
            connected = status()["intervals"]
            return {"result": {"services": {}, "identifier": "This PC", "intervals": connected}}
        if path == "/api/intervals/athlete":
            return intervals("GET", "")
        if path == "/api/intervals/events":
            return planned_workouts(query["oldest"], query["newest"])
        service = path.removeprefix("/api/upload/")
        if service in UPLOADS:
            ride = save_ride(body, query["id"], query["timestamp"])
            UPLOADS[service](ride, query.get("name", "Indoor ride"))
            return {"file": str(ride)}
        raise HelperError("Unknown request.")


def main():
    try:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:
        sys.exit(f"Port {PORT} is in use. Is the helper already running?")
    print(f"Auuki runs at http://localhost:{PORT}")
    print(f"Rides are kept in {RIDES_DIR}")
    print("Keep this window open while you ride. Close it to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
