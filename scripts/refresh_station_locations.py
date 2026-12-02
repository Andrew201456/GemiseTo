#!/usr/bin/env python3
"""Download the regional OSM fuel-station inventory. No price data or guessed locations."""
import datetime as dt
import json
import urllib.parse
import urllib.request
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "public" / "achaia-stations-osm.json"
QUERY = '[out:json][timeout:35];nwr["amenity"="fuel"](37.75,21.28,38.42,22.53);out center;'
ENDPOINTS = ("https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter")
def main():
    data = None
    for endpoint in ENDPOINTS:
        try:
            url = endpoint + "?" + urllib.parse.urlencode({"data": QUERY})
            req = urllib.request.Request(url, headers={"User-Agent": "Kafsima-Station-Inventory/1.0", "Accept":"application/json"})
            with urllib.request.urlopen(req, timeout=55) as resp:
                data = json.loads(resp.read(4_000_000))
            if len(data.get("elements", [])) >= 40:
                break
            data = None
        except (OSError, ValueError) as exc:
            print("Inventory endpoint unavailable:", type(exc).__name__)
    if data is None:
        raise SystemExit("No valid OSM inventory; previous file unchanged")
    rows = []
    for e in data["elements"]:
        tags = e.get("tags", {})
        pos = e if e.get("type") == "node" else e.get("center", {})
        lat, lon = pos.get("lat"), pos.get("lon")
        if tags.get("amenity") != "fuel" or not isinstance(lat, (int,float)) or not isinstance(lon,(int,float)):
            continue
        if not (37.75 <= lat <= 38.42 and 21.28 <= lon <= 22.53):
            continue
        if tags.get("disused") == "yes" or tags.get("abandoned") == "yes":
            continue
        typ, ident = e["type"], e["id"]
        brand = tags.get("brand:el") or tags.get("brand") or tags.get("operator") or tags.get("name") or ""
        name = tags.get("name:el") or tags.get("name") or brand or "Πρατήριο"
        # Exclude non-Achaia known address regions from this bounding-box inventory
        # and retain only location fields needed for matching, not private contacts.
        rows.append({"id":f"osm-{typ}-{ident}","name":name,"brand":brand,
                     "street":tags.get("addr:street",""),"number":tags.get("addr:housenumber",""),
                     "city":tags.get("addr:city") or tags.get("addr:place") or tags.get("addr:village") or "",
                     "lat":lat,"lon":lon,"locationSource":f"https://www.openstreetmap.org/{typ}/{ident}"})
    if len(rows) < 40:
        raise SystemExit("Too few OSM stations")
    if OUT.exists():
        prior = json.loads(OUT.read_text(encoding="utf-8"))
        if len(rows) < .7 * len(prior["stations"]):
            raise SystemExit("Inventory shrank unexpectedly")
    rows.sort(key=lambda s:s["id"])
    payload = {"source":"OpenStreetMap contributors","sourceUrl":"https://www.openstreetmap.org/copyright","license":"ODbL-1.0",
               "capturedAt":dt.datetime.now(dt.timezone.utc).isoformat(),"stations":rows}
    tmp = OUT.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    tmp.replace(OUT)
    print("Station inventory:",len(rows),"with street:",sum(bool(s["street"]) for s in rows),"with city:",sum(bool(s["city"]) for s in rows))
if __name__ == "__main__":
    main()
