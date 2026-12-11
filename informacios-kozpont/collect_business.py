import datetime as dt
import json
import time
import re
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.cookiejar import CookieJar
from html.parser import HTMLParser
from pathlib import Path
from zoneinfo import ZoneInfo

BASE = Path(__file__).parent
TZ = ZoneInfo("Europe/Budapest")
EER = "https://eer.sztfh.hu"
NAV = "https://arveres.nav.gov.hu"
EEN = "https://een.ec.europa.eu"
EEN_SEARCH = EEN + ("/partnering-opportunities?node_partnering_opportunities_profile_type%5B0%5D=4294"
                    "&node_partnering_opportunities_partnership_type%5B0%5D=4346&f%5B0%5D=p%3A4294&f%5B1%5D=tp%3A4346")
TED = "https://api.ted.europa.eu/v3/notices/search"
EU_COUNTRIES = ("AUT BEL BGR CYP CZE DEU DNK ESP EST FIN FRA GRC HRV IRL ITA LTU LUX "
                "LVA MLT NLD POL PRT ROU SVK SVN SWE")
EU_ISO2 = set("AT BE BG CY CZ DE DK ES EE FI FR GR HR IE IT LT LU LV MT NL PL PT RO SE SI SK".split())
COMPANY_SHARE = r"uzletresz|tarsasagi reszesedes|cegreszesedes|cegeladas|elado ceg|elado vallalkozas"


def fetch(url, data=None, *, open_request=urllib.request.urlopen, default_encoding="utf-8"):
    headers = {"User-Agent": "GyusziUzletiFigyelo/1.0", "Accept": "application/json, text/html"}
    body = None
    if data is not None:
        body = json.dumps(data).encode("utf-8")
        headers["Content-Type"] = "application/json"
    for attempt in range(2):
        try:
            with open_request(urllib.request.Request(url, data=body, headers=headers), timeout=15) as response:
                encoding = response.headers.get_content_charset() or default_encoding
                return response.read(5_000_000).decode(encoding)
        except urllib.error.HTTPError as error:
            if attempt or error.code not in {408, 429, 500, 502, 503, 504}:
                raise
            delay = error.headers.get("Retry-After", "")
            if error.code == 429 and (not delay.isdecimal() or int(delay) > 10):
                raise
            time.sleep(max(2, int(delay)) if delay.isdecimal() and int(delay) <= 10 else 2)
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if attempt:
                raise
            time.sleep(2)


def normalized(value):
    return "".join(c for c in unicodedata.normalize("NFKD", value.casefold()) if not unicodedata.combining(c))


def topic(title):
    value = normalized(title)
    for key, words in (
        ("ceg", COMPANY_SHARE),
        ("epites", r"epitesi munk|epitoipar|kivitelez|felujit|nyilaszar|construction|renovation|building works|bauarbeiten|sanierung|travaux"),
        ("ingatlan", r"ingatlan|telephely|raktarhelyiseg|garazs|parkolo|beallohely|tulajdoni|lakohaz|lakas|irodahaz|telek|tanya|belterulet|kulterulet"),
        ("takaritas", r"takarit|cleaning|reinigung|nettoyage|hazmester"),
        ("jarmu", r"jarmu|gepkocsi|teherauto|szemelyauto|flotta|motorkerekpar|\bbmw\b|\bskoda\b|\bpiaggio\b|\bvolkswagen\b|\btoyota\b|\bford\b|\bmercedes\b"),
        ("keszlet", r"keszlet|ruhazat|textil|raklap|csomagoloanyag|konyv|nagyker"),
        ("gep", r"gepsor|munkagep|eszterga|targonca|kompresszor|marogep|ipari gep|berendezes|szerszam"),
        ("szallitas", r"fuvar|szallitas|logisztik|logistic|freight|transportation"),
        ("karbantartas", r"karbantart|maintenance|wartung|uzemeltetes"),
    ):
        if re.search(words, value):
            return key
    return "egyeb"


def ownership(title, known_company=False):
    value = normalized(title)
    if not known_company and not re.search(COMPANY_SHARE, value):
        return None
    matches = list(re.finditer(r"(?<![\d,.+−-])(\d{1,3}(?:[,.]\d+)?)\s*%", value))
    if len(matches) != 1:
        return None
    match = matches[0]
    before = value[max(0, match.start() - 40):match.start()]
    after = value[match.end():match.end() + 40]
    if re.match(r"(?:-(?:os|es|as|ban|ben|nak|nek))?\s*(?:afa|kedvezmeny|arengedmeny|ingatlan)", after):
        return None
    if not known_company and not (re.search(COMPANY_SHARE, before) or re.search(COMPANY_SHARE, after)):
        return None
    result = float(match[1].replace(",", "."))
    return result if 0 < result <= 100 else None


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
            "ownership": ownership(title),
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


class NavRows(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows = []
        self.row = None
        self.cell = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "tr" and set(attrs.get("class", "").split()) & {"Bg1", "Bg2"}:
            self.row = {"cells": []}
        if self.row is None:
            return
        if tag == "td":
            self.cell = []
        if tag == "a" and "action.auction.AuctionSummaryAction" in attrs.get("href", ""):
            self.row["path"] = attrs["href"]

    def handle_data(self, value):
        if self.cell is not None:
            self.cell.append(value)

    def handle_endtag(self, tag):
        if self.row is None:
            return
        if tag == "td" and self.cell is not None:
            self.row["cells"].append(" ".join("".join(self.cell).split()))
            self.cell = None
        if tag == "tr":
            self.rows.append(self.row)
            self.row = None


def nav_datetime(value):
    try:
        return dt.datetime.strptime(value, "%Y.%m.%d. %H:%M").replace(tzinfo=TZ)
    except ValueError:
        return None


def nav_items(html, now, group):
    parser = NavRows()
    parser.feed(html)
    parser.close()
    if not parser.rows and not re.search(r"nincs.{0,80}(?:árverés|találat)|(?:Árverések|Árverési kategóriák).{0,3000}\(0\)", html, re.I | re.S):
        raise ValueError("A NAV válaszában nem található felismerhető árverési lista.")
    rows = {}
    for row in parser.rows:
        if len(row["cells"]) != 8 or "path" not in row:
            continue
        _, reference, title, amount, _, start, end, _ = row["cells"]
        url = urllib.parse.urljoin(NAV, row["path"])
        parsed = urllib.parse.urlsplit(url)
        ident = urllib.parse.parse_qs(parsed.query).get("auctionId", [""])[0]
        ends = nav_datetime(end)
        starts = nav_datetime(start)
        if parsed.netloc != urllib.parse.urlsplit(NAV).netloc or not ident.isdecimal() or not title or not ends or now >= ends:
            continue
        price = amount.replace(" ", "")
        rows[ident] = {
            "id": reference or ident, "title": title, "url": url, "source": "NAV", "kind": "nav",
            "region": "HU", "topic": group, "ownership": ownership(title, group == "ceg"),
            "deadline": ends.isoformat(), "deadlineLabel": "Árverés vége",
            "starts": starts.isoformat() if starts else None,
            "price": int(price) if price.isdecimal() else None, "priceLabel": "Becsérték",
        }
    return sorted(rows.values(), key=lambda row: row["deadline"])


def collect_nav(now, group, category, code, topic_name):
    rows = {}
    readable = False
    session = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))
    for stage, menu in (("meghirdetesek", "partnerMainPage"), ("futo_arveresek", "currentAuctionsPage")):
        base_url = f"{NAV}/index-{stage}-{group}.html?"

        def read_page():
            activate = (f"{base_url}.actionId=action.common.ActivateItemAction&item={menu}"
                        f"&auctionType={category}&FRAME_SKIP_DEJAVU=1")
            url = (f"{base_url}.actionId=action.auction.FilterAction&fi=kategoriaFilter"
                   f"&fk=auctionFilterData_{category}&v={code}&FRAME_SKIP_DEJAVU=1")
            fetch(activate, open_request=session.open, default_encoding="iso-8859-2")
            html = fetch(url, open_request=session.open, default_encoding="iso-8859-2")
            return nav_items(html, now, topic_name)

        page = safely_collect(f"NAV {topic_name} {stage}", read_page)
        if page is None:
            continue
        readable = True
        for row in page[:15]:
            rows[row["id"]] = row
    if not readable:
        raise ValueError("A NAV árverési listája nem érhető el.")
    return list(rows.values())


class EenCards(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows = []
        self.card = None
        self.field = None
        self.parts = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = attrs.get("class", "").split()
        if tag == "article" and "ecl-card" in classes:
            self.card = {"meta": []}
        if self.card is None:
            return
        if tag == "a" and attrs.get("href", "").startswith("/partnering-opportunities/"):
            self.card["path"] = attrs["href"]
            self.field, self.parts = (tag, "title"), []
        if tag == "li" and "ecl-content-block__primary-meta-item" in classes:
            self.field, self.parts = (tag, "meta"), []
        if tag == "p" and "title" in self.card and "description" not in self.card:
            self.field, self.parts = (tag, "description"), []

    def handle_data(self, value):
        if self.field:
            self.parts.append(value)

    def handle_endtag(self, tag):
        if self.card is not None and self.field and tag == self.field[0]:
            key = self.field[1]
            value = " ".join("".join(self.parts).split())
            if key == "meta":
                self.card[key].append(value)
            else:
                self.card[key] = value
            self.field = None
        if tag == "article" and self.card is not None:
            self.rows.append(self.card)
            self.card = None
            self.field = None


def een_items(html):
    parser = EenCards()
    parser.feed(html)
    parser.close()
    if not parser.rows and not re.search(r"Partnering opportunities\s*\(0\)", html):
        raise ValueError("Az EEN válaszában nem található felismerhető partnerkereső lista.")
    results = []
    for card in parser.rows:
        if len(card["meta"]) < 2 or card["meta"][0].casefold() != "business request":
            continue
        ident, title = card["meta"][1], card.get("title", "")
        match = re.fullmatch(r"BR([A-Z]{2})\d{11}", ident)
        if not match or not title or not re.fullmatch(r"/partnering-opportunities/[a-z0-9-]+", card.get("path", "")):
            continue
        country = match[1]
        description = card.get("description", "")
        text = title + " " + description
        looking = r"\b(?:seeks?|seeking|looks? for|looking for|searching for|in search of|needs?|wanted|required)\b"
        work = r"\b(?:subcontract\w*|outsourc\w*|contract manufactur\w*|manufacturing partner\w*|service provider\w*|production partner\w*)\b"
        if country not in (EU_ISO2 | {"HU"}) or not re.search(looking, title, re.I) or not re.search(work, text, re.I):
            continue
        results.append({
            "id": ident, "title": title, "titleLang": "en", "url": EEN + card["path"],
            "source": "EEN", "kind": "alvallalkozo", "region": "HU" if country == "HU" else "EU",
            "country": country, "topic": topic(text),
        })
    return results


def collect_een():
    rows = {}
    for page in range(5):
        for row in een_items(fetch(EEN_SEARCH + (f"&page={page}" if page else ""))):
            rows.setdefault(row["id"], row)
    return list(rows.values())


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
        nature = first_text(notice.get("contract-nature-main-proc"))
        category = topic(title)
        if nature == "works" and category in {"egyeb", "ingatlan"}:
            category = "epites"
        rows[ident] = {
            "id": ident, "title": title, "titleLang": lang,
            "url": "https://ted.europa.eu/hu/notice/-/detail/" + ident, "source": "TED",
            "kind": "tender", "region": region, "topic": category, "company": company,
            "isWork": nature in {"works", "services"},
            "country": first_text(notice.get("buyer-country")), "deadline": min(dates),
            "deadlineLabel": "Következő ajánlati dátum",
        }
    return sorted(rows.values(), key=lambda row: row["deadline"])


def collect_ted(now, region, countries, buyer_filter=None):
    lookback = (now - dt.timedelta(days=21)).strftime("%Y%m%d")
    query = (f"publication-date = ({lookback} <> {now:%Y%m%d}) AND notice-type IN (cn-standard cn-social cn-desg) "
             f"AND buyer-country IN ({countries})")
    if buyer_filter:
        query += " AND (" + buyer_filter + ")"
    query += " SORT BY publication-date DESC"
    rows = {}
    for page in range(1, 4):
        data = json.loads(fetch(TED, {
            "query": query,
            "fields": ["publication-number", "notice-title", "buyer-name", "buyer-country",
                       "deadline-receipt-tender-date-lot", "contract-nature-main-proc"],
            "limit": 100, "page": page, "scope": "ACTIVE", "onlyLatestVersions": True,
        }))
        for row in ted_items(data, now, region):
            rows[row["id"]] = row
        if len(data["notices"]) < 100:
            break
    return sorted(rows.values(), key=lambda row: row["deadline"])


def safely_collect(source, read, diagnostics=None):
    try:
        rows = read()
        print(f"{source}: {len(rows)} tétel")
        return rows
    except (OSError, ValueError, TypeError, KeyError) as error:
        if isinstance(error, urllib.error.HTTPError):
            detail = f"HTTP {error.code}"
        elif isinstance(error, (TimeoutError, urllib.error.URLError, ConnectionError)):
            detail = "Kapcsolati hiba vagy időtúllépés"
        else:
            detail = "Adatfeldolgozási hiba: " + type(error).__name__
        if diagnostics is not None:
            diagnostics[source] = detail
        print(f"{source}: {detail}")
        return None


def main():
    path = BASE / "business-data.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    now = dt.datetime.now(TZ)
    sources = [
        ("eer", lambda: collect_eer(now)),
        ("nav-jarmu", lambda: collect_nav(now, "ingosag", 1, 2, "jarmu")),
        ("nav-gep", lambda: collect_nav(now, "ingosag", 1, 5, "gep")),
        ("nav-keszlet", lambda: collect_nav(now, "ingosag", 1, 12, "keszlet")),
        ("nav-ceg", lambda: collect_nav(now, "uzletresz", 3, 48, "ceg")),
        ("een", collect_een),
        ("ted-hu", lambda: collect_ted(now, "HU", "HUN")),
        ("ted-hu-corporate", lambda: collect_ted(now, "HU", "HUN", 'buyer-name ~ "MÁV" OR buyer-name ~ "BKV" OR buyer-name ~ "MOL" OR buyer-name ~ "MVM" OR buyer-name ~ "Magyar Posta" OR buyer-name ~ "Budapest Airport"')),
        ("ted-hu-local", lambda: collect_ted(now, "HU", "HUN", 'buyer-name ~ "Zalaegerszeg" OR buyer-name ~ "Zala" OR buyer-name ~ "Budapest" OR buyer-name ~ "Szeged"')),
        ("ted-eu", lambda: collect_ted(now, "EU", EU_COUNTRIES)),
        ("ted-at", lambda: collect_ted(now, "EU", "AUT")),
    ]
    diagnostics = {}
    with ThreadPoolExecutor(max_workers=len(sources)) as pool:
        jobs = {source: pool.submit(safely_collect, source, read, diagnostics) for source, read in sources}
        for source, job in jobs.items():
            rows = job.result()
            entry = data.setdefault(source, {})
            entry.update(available=rows is not None, checked=now.isoformat(timespec="seconds"))
            if rows is not None:
                entry.update(updated=entry["checked"], items=rows, consecutiveFailures=0)
                entry.pop("lastError", None)
            else:
                entry["lastError"] = diagnostics.get(source, "Ismeretlen hiba")
                entry["consecutiveFailures"] = int(entry.get("consecutiveFailures", 0)) + 1
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


if __name__ == "__main__":
    main()
