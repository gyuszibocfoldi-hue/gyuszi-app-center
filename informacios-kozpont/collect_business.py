import datetime as dt
import json
import re
import unicodedata
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
from pathlib import Path
from zoneinfo import ZoneInfo

BASE = Path(__file__).parent
TZ = ZoneInfo("Europe/Budapest")
EER = "https://eer.sztfh.hu"
TED = "https://api.ted.europa.eu/v3/notices/search"
EU_COUNTRIES = ("AUT BEL BGR CYP CZE DEU DNK ESP EST FIN FRA GRC HRV IRL ITA LTU LUX "
                "LVA MLT NLD POL PRT ROU SVK SVN SWE")


def fetch(url, data=None):
    headers = {"User-Agent": "GyusziUzletiFigyelo/1.0", "Accept": "application/json, text/html"}
    body = None
    if data is not None:
        body = json.dumps(data).encode("utf-8")
        headers["Content-Type"] = "application/json"
    with urllib.request.urlopen(urllib.request.Request(url, data=body, headers=headers), timeout=20) as response:
        return response.read(5_000_000).decode("utf-8")


def normalized(value):
    return "".join(c for c in unicodedata.normalize("NFKD", value.casefold()) if not unicodedata.combining(c))


def topic(title):
    value = normalized(title)
    for key, words in (
        ("ingatlan", r"ingatlan|telephely|raktarhelyiseg|garazs|parkolo|beallohely|tulajdoni|lakohaz|lakas|irodahaz|telek|tanya|belterulet|kulterulet"),
        ("takaritas", r"takarit|cleaning|reinigung|nettoyage|hazmester"),
        ("jarmu", r"jarmu|gepkocsi|teherauto|szemelyauto|flotta|motorkerekpar|\bbmw\b|\bskoda\b|\bpiaggio\b|\bvolkswagen\b|\btoyota\b|\bford\b|\bmercedes\b"),
        ("keszlet", r"keszlet|ruhazat|textil|raklap|csomagoloanyag|konyv|nagyker"),
        ("gep", r"gepsor|munkagep|eszterga|targonca|kompresszor|marogep|ipari gep|berendezes|szerszam"),
    ):
        if re.search(words, value):
            return key
    return "egyeb"


class EerCards(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows = []
        self.card = None
        self.field = None
        self.depth = 0

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        test_id = attrs.get("data-testid", "")
        if tag == "div" and re.fullmatch(r"offer-card-\d+", test_id):
            if self.card:
                self.rows.append(self.card)
            self.card = {"cells": []}
            self.field = None
        if self.card is None:
            return

        if self.field == "title" and tag == "a":
            self.card["path"] = attrs.get("href", "")
        if self.field:
            if self.field_tag == tag:
                self.depth += 1
        else:
            field = {
                "offer-list-name": "title",
                "offer-list-icons": "status",
                "offer-list-type-comp": "company",
            }.get(test_id)
            if tag == "div" and "eeroffercardinfocell" in attrs:
                field = "cell"
            if field:
                self.field, self.field_tag, self.depth = field, tag, 1
                self.buffer = []

    def handle_endtag(self, tag):
        if not self.field or self.field_tag != tag:
            return
        self.depth -= 1
        if self.depth == 0:
            value = " ".join(" ".join(self.buffer).split())
            if self.field == "cell":
                self.card["cells"].append(value)
            else:
                self.card[self.field] = value
            self.field = None

    def handle_data(self, value):
        if self.field:
            self.buffer.append(value)

    def close(self):
        super().close()
        if self.card:
            self.rows.append(self.card)


def eer_datetime(value):
    if not value:
        return None
    try:
        return dt.datetime.strptime(value, "%Y.%m.%d - %H:%M").replace(tzinfo=TZ)
    except ValueError:
        return None


def eer_items(html, now):
    parser = EerCards()
    parser.feed(html)
    parser.close()
    if not parser.rows:
        raise ValueError("Az EÉR válaszában nincs felismerhető hirdetménylista.")
    rows = []
    for card in parser.rows:
        path, title = card.get("path", ""), card.get("title", "")
        if not title or not re.fullmatch(r"/(?:arveres/A|palyazat/P)\d+", path):
            continue
        status = card.get("status", "")
        if not re.search(r"(?:^|\s)(?:Meghirdetve|Aktív|Beléptetés alatt)(?:\s|$)", status):
            continue
        cells = dict(zip(card["cells"][::2], card["cells"][1::2]))
        application = eer_datetime(cells.get("Jelentkezési határidő:"))
        ends = eer_datetime(cells.get("Vége:"))
        cutoff = application or ends
        if not cutoff or cutoff <= now or (ends and ends <= now):
            continue
        price_label = "Kikiáltási ár" if "Kikiáltási ár:" in cells else "Minimálár"
        price_text = cells.get(price_label + ":", "")
        price = re.search(r"^([0-9 ]+)\s*Ft(?:\s|$)", price_text)
        rows.append({
            "id": path.rsplit("/", 1)[-1], "title": title, "url": EER + path, "source": "EÉR",
            "kind": "arveres" if path.startswith("/arveres/") else "ertekesites",
            "region": "HU", "topic": topic(title), "company": card.get("company"),
            "deadline": cutoff.isoformat(), "deadlineLabel": "Jelentkezés" if application else "Eljárás vége",
            "ends": ends.isoformat() if ends and application and ends != application else None,
            "price": int(price[1].replace(" ", "")) if price else None,
            "priceLabel": price_label, "priceText": price_text,
        })
    return rows


def collect_eer(now):
    rows = {}
    for p in range(1, 5):
        url = EER + ("/" if p == 1 else f"/oldal/{p}")
        for row in eer_items(fetch(url), now):
            rows.setdefault(row["id"], row)
    return sorted(rows.values(), key=lambda row: row["deadline"])


def first_text(value):
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, list):
        return next((text for element in value if (text := first_text(element))), "")
    return ""


def localized(value):
    if not isinstance(value, dict):
        return first_text(value), ""
    languages = {key.lower(): text for key, raw in value.items() if (text := first_text(raw))}
    for key in ("hun", "hu", "eng", "en", "deu", "de"):
        if key in languages:
            return languages[key], key
    return next(((text, key) for key, text in languages.items()), ("", ""))


def ted_items(data, now, region):
    if data.get("timedOut"):
        raise ValueError("A TED keresése félbeszakadt.")
    rows = {}
    for notice in data["notices"]:
        ident = notice.get("publication-number", "")
        if not re.fullmatch(r"\d{1,9}-\d{4}", ident):
            continue
        title, lang = localized(notice.get("notice-title"))
        dates = [d[:10] for d in (notice.get("deadline-receipt-tender-date-lot") or [])
                 if isinstance(d, str) and re.match(r"^\d{4}-\d{2}-\d{2}", d) and d[:10] >= now.date().isoformat()]
        if not title or not dates:
            continue
        company, _ = localized(notice.get("buyer-name"))
        rows[ident] = {
            "id": ident, "title": title, "titleLang": lang,
            "url": "https://ted.europa.eu/hu/notice/-/detail/" + ident, "source": "TED",
            "kind": "tender", "region": region, "topic": topic(title), "company": company,
            "country": first_text(notice.get("buyer-country")), "deadline": min(dates),
            "deadlineLabel": "Következő ajánlati dátum",
        }
    return sorted(rows.values(), key=lambda row: row["deadline"])


def collect_ted(now, region, countries):
    lookback = (now - dt.timedelta(days=21)).strftime("%Y%m%d")
    query = (f"publication-date = ({lookback} <> {now:%Y%m%d}) AND notice-type IN (cn-standard cn-social cn-desg) "
             f"AND buyer-country IN ({countries}) SORT BY publication-date DESC")
    data = fetch(TED, {
        "query": query,
        "fields": ["publication-number", "notice-title", "buyer-name", "buyer-country",
                   "deadline-receipt-tender-date-lot"],
        "limit": 100, "page": 1, "scope": "ACTIVE", "onlyLatestVersions": True,
    })
    return ted_items(json.loads(data), now, region)


def safely_collect(source, read):
    try:
        rows = read()
        print(f"{source}: {len(rows)} tétel")
        return rows
    except (OSError, ValueError, TypeError, KeyError) as error:
        error_body = ""
        if isinstance(error, urllib.error.HTTPError):
            error_body = " " + error.read(400).decode("utf-8", errors="replace")
        print(f"{source}: {error}{error_body}")
        return None


def main():
    path = BASE / "business-data.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    now = dt.datetime.now(TZ)
    sources = [
        ("eer", lambda: collect_eer(now)),
        ("ted-hu", lambda: collect_ted(now, "HU", "HUN")),
        ("ted-eu", lambda: collect_ted(now, "EU", EU_COUNTRIES)),
    ]
    with ThreadPoolExecutor(max_workers=len(sources)) as pool:
        jobs = {source: pool.submit(safely_collect, source, read) for source, read in sources}
        for source, job in jobs.items():
            rows = job.result()
            entry = data.setdefault(source, {})
            entry.update(available=rows is not None, checked=now.isoformat(timespec="seconds"))
            if rows is not None:
                entry.update(updated=entry["checked"], items=rows)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


if __name__ == "__main__":
    main()
