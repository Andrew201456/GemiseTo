#!/usr/bin/env python3
"""Collect visible public fuel-price result tables, with a human-operated browser.
No CAPTCHA solving, hidden endpoints, cookies export or scheduled crawling.
Install: python -m pip install playwright
         python -m playwright install chromium
Run:     python scripts/collect_fuelprices.py
"""
import argparse
import csv
import datetime as dt
import hashlib
import json
from pathlib import Path
from urllib.parse import urlparse
import re
import unicodedata

START = "https://www.fuelprices.gr/GetGeography?nomos=13000000"
HOSTS = {"www.fuelprices.gr", "fuelprices.gr"}

def normalize(text):
    return "".join(c for c in unicodedata.normalize("NFD", str(text).casefold())
                   if not unicodedata.combining(c)).replace("ς", "σ")

def is_result_table(table):
    # Fail closed: only tables with price and station/address headings,
    # and at least one plausible per-unit price in the displayed cells.
    rows = table.get("rows", [])
    heading = normalize(" ".join(" ".join(row) for row in rows[:3]))
    return (any(word in heading for word in ("τιμη", "τιμεσ", "price")) and
            any(word in heading for word in ("πρατηρ", "διευθυνσ", "επωνυμ", "εταιρ", "address", "station")) and
            any(re.fullmatch(r"\s*[0-9]{1,2}[.,][0-9]{2,3}\s*(?:€|€/l)?\s*", cell, re.I)
                for row in rows[1:] for cell in row))

def get_visible_tables(page):
    if urlparse(page.url).hostname not in HOSTS:
        raise ValueError("Select the official fuelprices.gr result page.")
    # Read rendered visible tables only; do not read challenge data or hidden inputs.
    tables = page.locator("table").evaluate_all("""tables => tables.filter(t =>
      t.getClientRects().length && getComputedStyle(t).visibility !== 'hidden')
      .map(t => ({rows: Array.from(t.rows).filter(r =>
      r.closest('table') === t && r.getClientRects().length).map(r =>
      Array.from(r.cells).filter(c => c.getClientRects().length)
      .map(c => c.innerText.replace(/\\s+/g,' ').trim()))}))
      .filter(t => t.rows.length > 1 && t.rows.some(r => r.length >= 3))""")
    # Outer layout tables can contain copies of the inner results table.
    # Dedupe exactly repeated visible tables.
    found, seen = [], set()
    for table in tables:
        if not is_result_table(table):
            continue
        key = hashlib.sha256(json.dumps(table["rows"], ensure_ascii=False).encode()).hexdigest()
        if key not in seen:
            found.append(table)
            seen.add(key)
    return found

def save_capture(output, captures):
    output.mkdir(parents=True, exist_ok=True)
    file = output / "achaia-captures.json"
    payload = {"source": "fuelprices.gr", "region": "Αχαΐα",
               "regionCode": "13000000", "captures": captures}
    tmp = file.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(file)
    with (output / "achaia-tables.csv").open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        writer.writerow(["fuel", "captured_at", "table", "row", "visible_cells..."])
        for cap in captures:
            for i, table in enumerate(cap["tables"], 1):
                for j, cells in enumerate(table["rows"], 1):
                    writer.writerow([cap["fuel"], cap["capturedAt"], i, j, *cells])
    print(f"Saved {len(captures)} captures in {output.resolve()}")

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=Path("data/fuelprices"))
    args = parser.parse_args()
    from playwright.sync_api import sync_playwright
    captures = []
    existing = args.out / "achaia-captures.json"
    if existing.exists():
        captures = json.loads(existing.read_text(encoding="utf-8")).get("captures", [])
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=False)
        context = browser.new_context(locale="el-GR")
        page = context.new_page()
        page.goto(START, wait_until="domcontentloaded", timeout=60000)
        print("Στον browser: επιλέξτε όλους τους δήμους και δημοτικά διαμερίσματα,")
        print("τον τύπο καυσίμου και ολοκληρώστε χειροκίνητα τυχόν CAPTCHA.")
        print("Ελέγξτε ότι τα αποτελέσματα αφορούν Αχαΐα.")
        print("Επιστρέψτε εδώ όταν εμφανιστεί ο πίνακας. Για έξοδο γράψτε q.")
        try:
            while True:
                label = input("Τύπος καυσίμου / σελίδα αποτελεσμάτων (ή q): ").strip()
                if label.lower() == "q":
                    break
                if not label:
                    continue
                try:
                    # Use the latest opened public results tab, if any.
                    active = next((p for p in reversed(context.pages)
                                   if urlparse(p.url).hostname in HOSTS), page)
                    tables = get_visible_tables(active)
                    if not tables:
                        print("Δεν εντοπίστηκε πίνακας με τιμές και στοιχεία πρατηρίου. "
                              "Δεν αποθηκεύτηκαν δεδομένα. Ελέγξτε τη σελίδα αποτελεσμάτων.")
                        continue
                    print(f"Βρέθηκαν {len(tables)} πίνακες. Πρώτες γραμμές:")
                    for table in tables:
                        print(table["rows"][:2])
                    if input("Αποθήκευση αυτών των αποτελεσμάτων; [y/N]: ").lower() != "y":
                        continue
                    cap = {"fuel": label, "capturedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
                           "tables": tables}
                    captures.append(cap)
                    save_capture(args.out, captures)
                    print("Για άλλη σελίδα ή άλλο καύσιμο, κάντε νέα δημόσια αναζήτηση στον browser.")
                except Exception as exc:
                    print("Αποτυχία ανάγνωσης:", exc)
        finally:
            browser.close()

if __name__ == "__main__":
    main()
