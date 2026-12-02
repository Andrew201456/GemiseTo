#!/usr/bin/env python3
"""Read-only public 4real table probe. Never updates production prices."""
import argparse
import collections
import datetime as dt
import hashlib
import json
import re
import unicodedata
import urllib.error
import urllib.request
import urllib.robotparser
from pathlib import Path
from bs4 import BeautifulSoup

URL = "https://www.4real.gr/FuelPrices/public/times/achaia/brand"
UA = "KafsimaPriceProbe/1.0"
FIELDS = ("95", "100", "super", "diesel", "heating", "lpg")
MAX_BYTES = 2_000_000

def get(url):
    request = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html,text/plain"})
    with urllib.request.urlopen(request, timeout=25) as response:
        if not response.url.startswith("https://www.4real.gr/"):
            raise ValueError("Unexpected redirect")
        raw = response.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError("Response too large")
        return raw, response.headers.get("Last-Modified")

def check_robots():
    parser = urllib.robotparser.RobotFileParser()
    try:
        raw, _ = get("https://www.4real.gr/robots.txt")
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return
        raise
    parser.parse(raw.decode("utf-8-sig").splitlines())
    if not parser.can_fetch(UA, URL):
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
    args.add_argument("--report", default="4real-probe.json")
    options = args.parse_args()
    self_test()
    if options.self_test:
        return
    check_robots()
    raw, last_modified = get(URL)
    rows = parse(raw)
    if not 100 <= len(rows) <= 350:
        raise ValueError("Unexpected number of station rows: " + str(len(rows)))
    report = summarize(rows, last_modified)
    if report["pricedStationRows"] < 10:
        raise ValueError("Too few priced stations")
    report["bodySha256"] = hashlib.sha256(raw).hexdigest()
    Path(options.report).write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))

if __name__ == "__main__":
    main()
