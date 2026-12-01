#!/usr/bin/env python3
"""Import only a provider-approved normalized Patras feed. Do not scrape websites."""
import datetime as dt
import json
import math
import os
import pathlib
import urllib.parse
import urllib.request

OUT = pathlib.Path(__file__).resolve().parents[1] / "public" / "patra-live.json"
FUELS = {"95", "98", "100", "diesel", "superdiesel", "premiumdiesel", "lpg"}
UTC = dt.timezone.utc

def timestamp(value):
    if not isinstance(value, str):
        raise ValueError("Missing timestamp")
    parsed = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    return parsed.replace(tzinfo=UTC) if parsed.tzinfo is None else parsed

def validate(data, now=None):
    now = now or dt.datetime.now(UTC)
    captured = timestamp(data["capturedAt"])
    if captured > now + dt.timedelta(minutes=10) or captured < now - dt.timedelta(days=2):
        raise ValueError("Provider snapshot timestamp is missing, old or in the future")
    rows = data.get("stations")
    if not isinstance(rows, list) or not 10 <= len(rows) <= 300:
        raise ValueError("Unexpected Patras station count")
    result, seen = [], set()
    for row in rows:
        ident = str(row.get("id", "")).strip()
        name, street = row.get("name"), row.get("street")
        if not ident or ident in seen or not isinstance(name, str) or not name.strip() or not isinstance(street, str):
            raise ValueError("Invalid or duplicate station")
        seen.add(ident)
        station = {"id": ident, "name": name[:200], "street": street[:250], "prices": {}}
        lat, lon = row.get("lat"), row.get("lon")
        if isinstance(lat, (int, float)) and isinstance(lon, (int, float)):
            if not (38.08 <= lat <= 38.40 and 21.55 <= lon <= 21.94):
                raise ValueError("Coordinates outside Patras area")
            station.update(lat=lat, lon=lon)
        for fuel, price in row.get("prices", {}).items():
            if fuel not in FUELS or not isinstance(price, dict):
                continue
            amount = price.get("amount")
            if isinstance(amount, bool) or not isinstance(amount, (int, float)) or not math.isfinite(amount) or not .1 <= amount <= 5:
                raise ValueError("Invalid per-litre price")
            updated = timestamp(price["updatedAt"])
            if updated > now + dt.timedelta(minutes=10):
                raise ValueError("Future declaration")
            if updated < now - dt.timedelta(days=14):
                continue
            station["prices"][fuel] = {"amount": amount, "updatedAt": price["updatedAt"]}
            if isinstance(price.get("product"), str):
                station["prices"][fuel]["product"] = price["product"][:150]
        if station["prices"]:
            result.append(station)
    if len(result) < 10:
        raise ValueError("Too few stations with valid dated prices")
    return {"mode": "api", "source": "FuelMap (εγκεκριμένη ροή)", "sourceUrl": "https://fuelmap.gr/", "capturedAt": data["capturedAt"], "city": "Πάτρα", "partial": bool(data.get("partial", True)), "stations": result}

def main():
    url = os.environ.get("FUELMAP_FEED_URL", "")
    if not url:
        print("No approved feed configured; preserving current data.")
        return
    if urllib.parse.urlparse(url).scheme != "https":
        raise SystemExit("Approved feed URL must use HTTPS")
    headers = {"Accept":"application/json","User-Agent":"Kafsima approved feed importer"}
    token = os.environ.get("FUELMAP_FEED_TOKEN")
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read(4_000_001))
    snapshot = validate(data)
    if OUT.exists():
        previous = json.loads(OUT.read_text())
        if timestamp(snapshot["capturedAt"]) < timestamp(previous["capturedAt"]):
            raise SystemExit("Refusing older data")
        if len(snapshot["stations"]) < .75 * len(previous["stations"]):
            raise SystemExit("Unexpected loss of coverage")
    body = json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n"
    if OUT.exists() and OUT.read_text() == body:
        print("Snapshot unchanged")
        return
    temp = OUT.with_suffix(".tmp")
    temp.write_text(body, encoding="utf-8")
    temp.replace(OUT)
    print(f"Saved {len(snapshot['stations'])} stations")
if __name__ == "__main__":
    main()
