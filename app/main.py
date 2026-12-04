import json
import logging
import os
import re
from datetime import datetime, timezone
from http.client import HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from math import asin, cos, isfinite, radians, sin, sqrt
from pathlib import Path
from threading import Lock
from time import monotonic
from urllib.error import HTTPError
from urllib.parse import parse_qs, quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from zoneinfo import ZoneInfo

LOGGER = logging.getLogger("bus")
STATIC = Path(__file__).with_name("static")
DIRECTIONS = ("inbound", "outbound")
STOP_ID = r"[0-9]{3}[A-Z0-9]{3,17}"
VEHICLE_ID = r"[A-Z0-9-]{1,32}"
LINE_ID = r"[A-Z0-9]{1,12}"
POSTCODE = r"(?:[A-Z]{1,2}[0-9][A-Z0-9]?|GIR) ?[0-9][A-Z]{2}"
VEHICLE_STOPS_PATH = rf"/api/stop/({STOP_ID})/vehicle/({VEHICLE_ID})/stops"
TFL_KEY = os.environ.get("TFL_APP_KEY", "").strip()
DIRECTION_CENTRE_NAME = os.environ.get("BUS_DIRECTION_CENTRE_NAME", "").strip() or "London"
CACHE = {}
CACHE_LOCK = Lock()
LONDON = ZoneInfo("Europe/London")
WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
TIMETABLE_PATH = rf"/api/stop/({STOP_ID})/timetable"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def tfl(path, params=None, ttl=0):
    now = monotonic()
    cache_key = (path, urlencode(params or {}))
    if ttl:
        with CACHE_LOCK:
            cached = CACHE.get(cache_key)
            if cached and cached[0] > now:
                return cached[1]

    query = dict(params or {})
    if TFL_KEY:
        query["app_key"] = TFL_KEY
    url = "https://api.tfl.gov.uk" + path
    if query:
        url += "?" + urlencode(query)
    request = Request(url, headers={
        "Accept": "application/json",
        "User-Agent": "BusDepartureBoard/1.0",
    })
    with build_opener(NoRedirect()).open(request, timeout=8) as response:
        body = response.read(2_000_001)
    if len(body) > 2_000_000:
        raise OSError("TfL response too large")
    try:
        data = json.loads(body)
    except ValueError as error:
        raise OSError("Invalid TfL response") from error
    if ttl:
        with CACHE_LOCK:
            if len(CACHE) >= 256:
                del CACHE[next(iter(CACHE))]
            CACHE[cache_key] = (monotonic() + ttl, data)
    return data


def coordinates(lat, lon):
    try:
        lat, lon = float(lat), float(lon)
    except (ValueError, TypeError):
        raise ValueError("Enter valid latitude and longitude.") from None
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError("Enter valid latitude and longitude.")
    return lat, lon


def direction_centre_coordinates():
    value = os.environ.get("BUS_DIRECTION_CENTRE_COORDINATES", "").strip() or "51.5074,-0.1278"
    try:
        return coordinates(*value.split(",", maxsplit=1))
    except (TypeError, ValueError):
        raise ValueError("BUS_DIRECTION_CENTRE_COORDINATES must be a latitude,longitude pair.") from None


DIRECTION_CENTRE = direction_centre_coordinates()


def lookup_postcode(raw):
    postcode = " ".join(raw.strip().upper().split())
    if not re.fullmatch(POSTCODE, postcode):
        raise ValueError("Enter a full UK postcode.")
    compact = postcode.replace(" ", "")
    postcode = f"{compact[:-3]} {compact[-3:]}"
    request = Request(
        "https://api.postcodes.io/postcodes/" + quote(postcode),
        headers={"Accept": "application/json"},
    )
    try:
        with build_opener(NoRedirect()).open(request, timeout=8) as response:
            body = response.read(16_385)
        if len(body) > 16_384:
            raise OSError("Postcode response too large")
        result = json.loads(body)["result"]
        lat, lon = coordinates(result["latitude"], result["longitude"])
    except HTTPError as error:
        if error.code == 404:
            raise ValueError("Postcode not found. Check it or use coordinates.") from None
        raise
    except (OSError, HTTPException, KeyError, TypeError, ValueError) as error:
        raise OSError("Postcode lookup failed") from error
    return {"lat": lat, "lon": lon, "postcode": postcode}


def search_bus_routes(feed, query):
    matches = []
    for item in feed:
        line = item["id"].upper()
        if not re.fullmatch(LINE_ID, line) or item.get("modeName") != "bus":
            continue
        endpoints = {}
        for section in item.get("routeSections") or []:
            origin, destination = section.get("originationName"), section.get("destinationName")
            if origin and destination:
                key = tuple(sorted((origin, destination)))
                endpoints.setdefault(key, [origin, destination])
        searchable = " ".join([line, *(name for pair in endpoints for name in pair)]).casefold()
        if all(word in searchable for word in query.split()):
            rank = 0 if line.casefold() == query else 1 if line.casefold().startswith(query) else 2
            matches.append((rank, line, list(endpoints.values())))
    matches.sort()
    return [{"line": line, "endpoints": endpoints} for _, line, endpoints in matches[:12]]


def schedule_days(name):
    name = name.strip().lower()
    if name in WEEKDAYS:
        return [WEEKDAYS.index(name)]
    if name == "daily":
        return range(7)
    match = re.fullmatch(r"([a-z]+)\s*(?:to|[-–])\s*([a-z]+)", name)
    if match and all(day in WEEKDAYS for day in match.groups()):
        start, end = map(WEEKDAYS.index, match.groups())
        return [(start + offset) % 7 for offset in range((end - start) % 7 + 1)]
    return []


def journey_minutes(journey):
    hour, minute = int(journey["hour"]), int(journey["minute"])
    if not (0 <= hour < 48 and 0 <= minute < 60):
        raise ValueError("Invalid timetable time")
    return hour * 60 + minute


def outside_service_hours(timetable, now):
    """Only classify an empty board when every timetable variant covers the week."""
    windows = []
    for route in timetable["routes"]:
        days_covered = set()
        for schedule in route["schedules"]:
            days = schedule_days(schedule["name"])
            if not days:
                return False
            start = journey_minutes(schedule["firstJourney"])
            end = journey_minutes(schedule["lastJourney"])
            if end < start:
                end += 1440
            if start >= 1440 or end - start >= 1440:
                return False
            days_covered.update(days)
            windows.extend((day * 1440 + start, day * 1440 + end) for day in days)
        if len(days_covered) != 7:
            return False
    minute = now.weekday() * 1440 + now.hour * 60 + now.minute
    week = 7 * 1440
    # Leave a margin for buses near the end of service or due within the next half hour.
    return bool(windows) and not any(
        start - 30 <= minute + offset <= end + 30
        for start, end in windows
        for offset in (-week, 0, week)
    )


def distance(origin, target):
    lat, lon = map(radians, origin)
    other_lat, other_lon = map(radians, target)
    haversine = sin((other_lat - lat) / 2) ** 2
    haversine += cos(lat) * cos(other_lat) * sin((other_lon - lon) / 2) ** 2
    return 12_742_000 * asin(sqrt(min(1, haversine)))


def stop_details(raw):
    stop_id = raw.get("naptanId") or raw.get("id") or raw.get("stationId") or ""
    if not re.fullmatch(STOP_ID, stop_id, re.I):
        return None
    try:
        lat, lon = coordinates(raw["lat"], raw["lon"])
    except (KeyError, ValueError, TypeError):
        return None
    return {
        "id": stop_id.upper(),
        "name": raw.get("name") or raw.get("commonName") or stop_id,
        "letter": raw.get("stopLetter") or "",
        "lat": lat,
        "lon": lon,
    }


def route_directions(feed, origin):
    sequences = {direction: [] for direction in DIRECTIONS}
    for sequence in feed["stopPointSequences"]:
        direction = (sequence.get("direction") or "").lower()
        if direction in sequences and len(sequence.get("stopPoint") or []) > 1:
            sequences[direction].append(sequence["stopPoint"])

    boarding = {}
    for direction, variants in sequences.items():
        boarding[direction] = {
            stop["id"]
            for variant in variants
            for raw in variant[:-1]
            if (stop := stop_details(raw))
        }

    result = []
    for direction, variants in sequences.items():
        candidates = []
        for variant in sorted(variants, key=len, reverse=True):
            terminal = variant[-1]
            destination = terminal.get("name") or terminal.get("commonName")
            stops = [stop_details(raw) for raw in variant[:-1]]
            for index, stop in enumerate(stops):
                if stop is None:
                    continue
                metres = distance(origin, (stop["lat"], stop["lon"]))
                centre_direction = direction_relative_to_centre(stops, index, stop_details(terminal))
                candidates.append((metres, stop, destination, centre_direction))
        if not candidates:
            continue
        metres, stop, destination, centre_direction = min(candidates, key=lambda item: item[0])
        opposite = "outbound" if direction == "inbound" else "inbound"
        result.append({
            "id": direction,
            "destination": destination or direction.title(),
            "centre_direction": centre_direction,
            "centre_label": f"{centre_direction.capitalize()} {DIRECTION_CENTRE_NAME}" if centre_direction else "",
            "shared": stop["id"] in boarding[opposite],
            "stop": {**stop, "distance": round(metres)},
        })
    if not result:
        raise KeyError("No route stop sequences received")
    return result


def direction_relative_to_centre(stops, index, terminal):
    def in_centre(stop):
        return stop and distance(DIRECTION_CENTRE, (stop["lat"], stop["lon"])) <= 400

    if in_centre(stops[index]):
        return ""
    if any(map(in_centre, [*stops[index + 1:], terminal])):
        return "towards"
    if any(map(in_centre, stops[:index])):
        return "away from"
    return ""


def nearby_stops(feed, origin):
    stops = {}
    for raw in feed["stopPoints"]:
        stop = stop_details(raw)
        if stop:
            stop["distance"] = round(distance(origin, (stop["lat"], stop["lon"])))
            stops[stop["id"]] = stop
    return sorted(stops.values(), key=lambda stop: (stop["distance"], stop["id"]))[:8]


def arrival_rows(feed, now):
    if not isinstance(feed, list):
        raise TypeError("Expected a prediction list")
    rows = []
    for raw in feed:
        if (raw.get("modeName") or "bus").lower() != "bus":
            continue
        try:
            expected = datetime.fromisoformat(raw["expectedArrival"].replace("Z", "+00:00"))
            seconds = (expected - now).total_seconds()
        except (AttributeError, KeyError, TypeError, ValueError):
            continue
        if not isfinite(seconds) or seconds < -30:
            continue
        rows.append({
            "line": (raw.get("lineId") or "").upper(),
            "vehicle": prediction_vehicle(raw),
            "stopId": (raw.get("naptanId") or "").upper(),
            "stopName": raw.get("stationName") or "",
            "destination": raw.get("destinationName") or raw.get("towards") or "Destination unavailable",
            "destinationId": (raw.get("destinationNaptanId") or "").upper(),
            "direction": (raw.get("direction") or "").lower(),
            "expected": expected.astimezone(timezone.utc).isoformat(timespec="milliseconds"),
        })
    return sorted(rows, key=lambda row: row["expected"])


def prediction_vehicle(raw):
    vehicle = str(raw.get("vehicleId") or "").upper()
    return vehicle if re.fullmatch(VEHICLE_ID, vehicle) else ""


def approach_stops(feed, now, vehicle, line, boarding_stop):
    stops = []
    seen = set()
    for row in arrival_rows(feed, now):
        if row["vehicle"] != vehicle or row["line"] != line or row["stopId"] in seen:
            continue
        if not re.fullmatch(STOP_ID, row["stopId"]):
            continue
        seen.add(row["stopId"])
        is_boarding = row["stopId"] == boarding_stop
        stops.append({
            "name": row["stopName"] or row["stopId"],
            "expected": row["expected"],
            "boarding": is_boarding,
        })
        if is_boarding:
            return stops
    return []


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = urlsplit(self.path)
        assets = {
            "/": ("index.html", "text/html"),
            "/board.css": ("board.css", "text/css"),
            "/board.js": ("board.js", "text/javascript"),
            "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json"),
            "/icons/favicon.png": ("icons/favicon.png", "image/png"),
            "/icons/apple-touch-icon.png": ("icons/apple-touch-icon.png", "image/png"),
            "/icons/icon-192.png": ("icons/icon-192.png", "image/png"),
            "/icons/icon-512.png": ("icons/icon-512.png", "image/png"),
        }
        if path.path in assets:
            name, mime = assets[path.path]
            self.send_body(200, (STATIC / name).read_bytes(), mime)
            return
        try:
            result = self.api(path.path, parse_qs(path.query))
        except ValueError as error:
            self.send_json(400, {"error": str(error)})
        except (OSError, HTTPException, KeyError, TypeError, AttributeError) as error:
            reason = f"HTTP {error.code}" if isinstance(error, HTTPError) else type(error).__name__
            LOGGER.warning(
                "TfL request failed endpoint=%s reason=%s auth=%s",
                self.api_endpoint(), reason, "key" if TFL_KEY else "anonymous",
            )
            service = "Postcode lookup" if path.path == "/api/postcode" else "TfL"
            self.send_json(502, {"error": f"{service} is unavailable. Try again in a moment."})
        else:
            if result is None:
                self.send_json(404, {"error": "Page not found."})
            else:
                self.send_json(200, result)

    def api(self, path, query):
        if path == "/api/health":
            return {"status": "ok", "service": "bus"}
        if path == "/api/postcode":
            return lookup_postcode(query.get("postcode", [""])[0])
        if path == "/api/bus-routes":
            search = " ".join(query.get("q", [""])[0].casefold().split())
            if not 1 <= len(search) <= 80:
                raise ValueError("Enter a bus route number or destination.")
            feed = tfl("/Line/Mode/bus/Route", ttl=3600)
            return {"routes": search_bus_routes(feed, search)}
        if match := re.fullmatch(TIMETABLE_PATH, path):
            stop_id = match[1]
            line = query.get("line", [""])[0].upper()
            direction = query.get("direction", [""])[0]
            if not re.fullmatch(LINE_ID, line) or direction not in DIRECTIONS:
                raise ValueError("Enter a valid bus route and direction.")
            try:
                feed = tfl(f"/Line/{line.lower()}/Timetable/{stop_id}",
                           {"direction": direction}, ttl=3600)
                timetable = feed["timetable"]
                outside = (timetable["departureStopId"].upper() == stop_id
                           and outside_service_hours(timetable, datetime.now(LONDON)))
            except (OSError, HTTPException, KeyError, TypeError, ValueError, AttributeError):
                outside = False
            return {"outsideServiceHours": outside}
        if match := re.fullmatch(rf"/api/stop/({STOP_ID})/arrivals", path):
            stop_id = match[1]
            feed = tfl(f"/StopPoint/{stop_id}/Arrivals", ttl=10)
            return {"arrivals": arrival_rows(feed, datetime.now(timezone.utc))}
        if match := re.fullmatch(VEHICLE_STOPS_PATH, path):
            stop_id, vehicle = match.groups()
            line = query.get("line", [""])[0].upper()
            if not re.fullmatch(LINE_ID, line):
                raise ValueError("Enter a valid bus route.")
            feed = tfl(f"/Vehicle/{vehicle}/Arrivals", ttl=10)
            return {"stops": approach_stops(feed, datetime.now(timezone.utc), vehicle, line, stop_id)}
        if path in {"/api/nearby", "/api/route"}:
            origin = coordinates(query.get("lat", [""])[0], query.get("lon", [""])[0])
            if path == "/api/nearby":
                lat, lon = origin
                feed = tfl("/StopPoint", {
                    "lat": lat, "lon": lon, "radius": 1000,
                    "stopTypes": "NaptanPublicBusCoachTram", "modes": "bus",
                })
                return {"stops": nearby_stops(feed, origin)}
            line = query.get("line", [""])[0].upper()
            if not re.fullmatch(LINE_ID, line):
                raise ValueError("Enter a TfL bus route such as N281.")
            feed = tfl(f"/Line/{line.lower()}/Route/Sequence/all", ttl=900)
            return {"directions": route_directions(feed, origin)}
        return None

    def api_endpoint(self):
        path = self.path.partition("?")[0]
        if path in {"/api/health", "/api/nearby", "/api/route", "/api/postcode", "/api/bus-routes"}:
            return path.rsplit("/", 1)[1]
        if re.fullmatch(TIMETABLE_PATH, path):
            return "timetable"
        if re.fullmatch(rf"/api/stop/({STOP_ID})/arrivals", path):
            return "arrivals"
        if re.fullmatch(VEHICLE_STOPS_PATH, path):
            return "vehicle-stops"
        return "unknown"

    def send_json(self, status, value):
        ray = self.headers.get("CF-Ray", "")
        if not re.fullmatch(r"[a-fA-F0-9]{16}(?:-[A-Z]{3})?", ray):
            ray = "-"
        LOGGER.info("API response endpoint=%s status=%d cf_ray=%s", self.api_endpoint(), status, ray)
        self.send_body(status, json.dumps(value).encode(), "application/json")

    def send_body(self, status, body, mime):
        self.send_response(status)
        content_type = mime if mime == "image/png" else f"{mime}; charset=utf-8"
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format, *args):
        # Request URLs can contain a home or device location.
        pass


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    with ThreadingHTTPServer(("", 8080), Handler) as server:
        server.serve_forever()
