#!/usr/bin/env python3
"""Validate public 4real table and optionally publish a separate observation snapshot."""
import argparse
import collections
import datetime as dt
import hashlib
import json
import re
import unicodedata
import urllib.parse
import urllib.error
import urllib.request
import urllib.robotparser
from pathlib import Path
from bs4 import BeautifulSoup

URL = "https://www.4real.gr/FuelPrices/public/times/achaia/brand"
UA = "KafsimaPriceProbe/1.0"
FIELDS = ("95", "100", "super", "diesel", "heating", "lpg")
MAX_BYTES = 2_000_000
LIVE_FUELS = ("95", "diesel", "lpg")
ROOT = Path(__file__).resolve().parents[1]
SNAPSHOT = ROOT / "public" / "achaia-4real.json"

def get(url):
    request = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html,text/plain"})
    with urllib.request.urlopen(request, timeout=25) as response:
        if not response.url.startswith("https://www.4real.gr/"):
            raise ValueError("Unexpected redirect")
        raw = response.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError("Response too large")
        return raw, response.headers.get("Last-Modified")

def check_robots(url=URL):
    parser = urllib.robotparser.RobotFileParser()
    try:
        raw, _ = get("https://www.4real.gr/robots.txt")
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return
        raise
    parser.parse(raw.decode("utf-8-sig").splitlines())
    if not parser.can_fetch(UA, url):
        raise PermissionError("robots.txt disallows collection")

def clean(text):
    return " ".join(text.split())

def normalized(text):
    return "".join(c for c in unicodedata.normalize("NFD", text.casefold()) if not unicodedata.combining(c) and c.isalnum())

def parse(raw):
    soup = BeautifulSoup(raw, "html.parser")
    result = []
    for table in soup.find_all("table"):
        rows = [r for r in table.find_all("tr") if r.find_parent("table") is table]
        header = next((i for i, row in enumerate(rows)
                       if all(normalized(word) in normalized(row.get_text(" ", strip=True))
                              for word in ("95", "100", "super", "κινησης", "θερμανσης", "υγραεριο"))), None)
        if header is None:
            continue
        candidate = []
        for row in rows[header + 1:]:
            cells = row.find_all(["td", "th"], recursive=False)
            if len(cells) != 8:
                continue
            image = cells[0].find("img")
            brand = clean((image.get("alt", "") if image else "") or cells[0].get_text(" ", strip=True))
            street = clean(cells[1].get_text(" ", strip=True))
            street = re.split(r",?\s*Τ\s*:\s*", street, maxsplit=1)[0].strip()
            if not street:
                if all(clean(c.get_text(" ", strip=True)) in ("", "-", "—", "–", "---") for c in cells[2:]):
                    continue
                raise ValueError("Missing address on priced row")
            if not brand:
                brand = clean((image.get("title", "") if image else "") or cells[0].get("title", "")) or "Άγνωστο σήμα"
            prices = {}
            for fuel, cell in zip(FIELDS, cells[2:]):
                value = clean(cell.get_text(" ", strip=True))
                if value in ("", "-", "—", "–", "---"):
                    continue
                if not re.fullmatch(r"\d{1,2}[,.]\d{2,3}", value):
                    raise ValueError("Unexpected price format: " + value[:30])
                price = float(value.replace(",", "."))
                if not .1 <= price <= 5:
                    raise ValueError("Price out of range")
                prices[fuel] = {"amount": price, "updatedAt": None}
            candidate.append({"name":brand,"street":street,"prices":prices})
        if len(candidate) > len(result):
            result = candidate
    if not result:
        raise ValueError("Expected fuel table not found")
    return result

def summarize(rows, last_modified=None):
    counts = collections.Counter()
    for row in rows:
        counts.update(row["prices"].keys())
    return {
        "source": "4real.gr",
        "sourceUrl": URL,
        "fetchedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "httpLastModified": last_modified,
        "declarationDatesVerified": False,
        "stationRows": len(rows),
        "pricedStationRows": sum(bool(r["prices"]) for r in rows),
        "unknownBrandRows": sum(r["name"] == "Άγνωστο σήμα" for r in rows),
        "priceCounts": dict(counts),
        "missingPricesAreNotZero": True,
        "publishedToApp": False,
    }

def brand_key(value):
    first = value.split("·")[0].strip()
    n = normalized(first)
    return {"εκο":"eko","ετεκα":"eteka","ελιν":"elin","αιγαιο":"aegean"}.get(n, n)

def address_key(value):
    value = unicodedata.normalize("NFD", value.casefold())
    value = "".join(c for c in value if not unicodedata.combining(c))
    value = value.replace("ς", "σ")
    value = re.sub(r"\b262\s*26\b", "", value)
    value = re.sub(r"\b(?:λεωφοροσ|λεωφ)\b\.?", "", value)
    value = re.sub(r"\b(?:γεωργιου|γεωργ)\b\.?", "γ", value)
    value = re.sub(r"\b(?:εθνικη\s+οδοσ|ε\s*\.\s*ο\s*\.|νεο)\s*", "εο ", value)
    value = re.sub(r"[\W_]+", " ", value).strip()
    return re.sub(r"\s+πατρα$", "", value).strip()

def make_snapshot(rows, captured, base):
    lookup = collections.defaultdict(list)
    for old in base.get("stations", []):
        if (isinstance(old.get("lat"), (float, int)) and isinstance(old.get("lon"), (float, int))
            and 38.08 <= old["lat"] <= 38.40 and 21.55 <= old["lon"] <= 21.94):
            lookup[(brand_key(old["name"]), address_key(old["street"]))].append(old)
    stations, seen = [], set()
    for row in rows:
        prices = {f: {"amount": row["prices"][f]["amount"], "updatedAt": None, "observedAt": captured}
                  for f in LIVE_FUELS if f in row["prices"]}
        if not prices:
            continue
        name, street = row["name"], row["street"]
        if not name or not street or name == "Άγνωστο σήμα":
            raise ValueError("Unidentified priced station")
        key = normalized(name) + "|" + normalized(street)
        if key in seen:
            raise ValueError("Duplicate priced station")
        seen.add(key)
        st = {"id": "4real-" + hashlib.sha256(key.encode()).hexdigest()[:20],
              "name": name, "street": street, "city": "Αχαΐα", "prices": prices}
        # Only attach existing coordinates when the 4real address explicitly says Patras
        # and a unique normalized brand/address match exists. Never guess coordinates.
        if re.search(r",\s*Πάτρα\s*$", street, re.I):
            matches = lookup.get((brand_key(name), address_key(street)), [])
            if len(matches) == 1:
                old = matches[0]
                st.update(lat=old["lat"], lon=old["lon"])
                if old.get("locationSource"):
                    st["locationSource"] = old["locationSource"]
        stations.append(st)
    counts = collections.Counter(f for st in stations for f in st["prices"])
    if len(stations) < 20 or any(counts[f] < 3 for f in LIVE_FUELS):
        raise ValueError("Unexpectedly sparse observation; preserving previous snapshot")
    stations.sort(key=lambda st: st["id"])
    canonical = [{"id": st["id"], "prices": {f:p["amount"] for f,p in st["prices"].items()}} for st in stations]
    digest = hashlib.sha256(json.dumps(canonical, sort_keys=True).encode()).hexdigest()
    return {"mode": "api", "source": "4real.gr", "sourceUrl": URL, "city": "Αχαΐα",
            "capturedAt": captured, "declarationDatesVerified": False, "partial": True,
            "priceHash": digest, "stationRows": len(rows), "stations": stations}

def publish_snapshot(snapshot):
    if SNAPSHOT.exists():
        previous = json.loads(SNAPSHOT.read_text(encoding="utf-8"))
        if previous["capturedAt"] > snapshot["capturedAt"]:
            raise ValueError("Refusing older observations")
        for f in LIVE_FUELS:
            old_count = sum(f in st["prices"] for st in previous["stations"])
            new_count = sum(f in st["prices"] for st in snapshot["stations"])
            if new_count < old_count * .65:
                raise ValueError("Coverage dropped sharply for " + f)
    tmp = SNAPSHOT.with_suffix(".tmp")
    tmp.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(SNAPSHOT)

def self_test():
    head = "<tr><th colspan='2'>πρατήριο</th><th>αμόλυβδη 95</th><th>100</th><th>super</th><th>πετρέλαιο κίνησης</th><th>θέρμανσης</th><th>υγραέριο κίνησης</th></tr>"
    row = "<tr><td><img alt='TEST'></td><td>Δοκιμή 1, Πάτρα, Τ: 123</td><td>1,800</td><td>2,010</td><td>-</td><td>1,790</td><td>-</td><td>1,200</td></tr>"
    data = parse(("<meta charset=\"utf-8\"><table>" + head + row + "</table>").encode("utf-8"))
    assert data[0]["street"] == "Δοκιμή 1, Πάτρα"
    assert data[0]["prices"]["95"] == {"amount": 1.8, "updatedAt": None}
    assert data[0]["prices"]["lpg"]["amount"] == 1.2
    assert "heating" not in data[0]["prices"]
    assert "super" not in data[0]["prices"]
    try:
        parse(b"<html>403</html>")
    except ValueError:
        pass
    else:
        raise AssertionError("Invalid HTML accepted")
    print("Synthetic parser tests passed")

def main():
    args = argparse.ArgumentParser()
    args.add_argument("--self-test", action="store_true")
    args.add_argument("--publish", action="store_true", help="Write separate validated observations")
    args.add_argument("--report", default="4real-probe.json")
    options = args.parse_args()
    self_test()
    if options.self_test:
        return
    check_robots()
    raw, last_modified = get(URL)
    rows = parse(raw)
    # A single public station link from the table, to inspect its location metadata.
    soup = BeautifulSoup(raw, "html.parser")
    link = soup.find("a", href=re.compile(r"^/FuelPrices/public/show-fuel-prices\?.*selected=\d+"))
    if link:
        selected = urllib.parse.urljoin(URL, link["href"])
        try:
            check_robots(selected)
            detail, _ = get(selected)
            doc = BeautifulSoup(detail, "html.parser")
            scripts = [tag.get("src") for tag in doc.find_all("script") if tag.get("src")]
            print("Public station page script paths:", json.dumps(scripts, ensure_ascii=False)[:1800])
            for tag in doc.find_all("script"):
                code = tag.string or ""
                # Only extract geographic coordinate pairs and their immediate context.
                for match in list(re.finditer(r"(?<!\d)3[678]\.\d{3,}\s*[,;]\s*2[12]\.\d{3,}", code))[:3]:
                    print("Coordinate context:", code[max(0,match.start()-45):match.end()+45].replace("\n"," "))
        except (ValueError, PermissionError, OSError) as exc:
            print("Public detail unavailable:", type(exc).__name__)
    if not 100 <= len(rows) <= 350:
        raise ValueError("Unexpected number of station rows: " + str(len(rows)))
    report = summarize(rows, last_modified)
    if report["pricedStationRows"] < 10:
        raise ValueError("Too few priced stations")
    report["bodySha256"] = hashlib.sha256(raw).hexdigest()
    snapshot = make_snapshot(rows, report["fetchedAt"], json.loads((ROOT / "public/patra.json").read_text(encoding="utf-8")))
    report["priceHash"] = snapshot["priceHash"]
    report["publishableStations"] = len(snapshot["stations"])
    report["mappedStations"] = sum("lat" in st for st in snapshot["stations"])
    if options.publish:
        publish_snapshot(snapshot)
        report["snapshotWritten"] = True
    Path(options.report).write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))

if __name__ == "__main__":
    main()
