import argparse
import datetime as dt
import json
import re
import sys
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
from pathlib import Path
from zoneinfo import ZoneInfo

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE.parent / "informacios-kozpont"))
from collect_business import collect_een

TZ = ZoneInfo("Europe/Budapest")
EU = set("AT BE BG CY CZ DE DK EE ES FI FR GR HR IE IT LT LU LV MT NL PL PT RO SE SI SK".split())
REGIONS = {
    "AT-1": "Burgenland", "AT-3": "Alsó-Ausztria", "AT-6": "Stájerország", "AT-9": "Bécs",
    "AT-4": "Felső-Ausztria", "AT-5": "Salzburg",
    "AT-2": "Karintia", "AT-7": "Tirol", "AT-8": "Vorarlberg",
}
BORDER_PLACES = {
    "AT-1": r"burgenland|eisenstadt|oberwart|gussing|jennersdorf|oberpullendorf|pinkafeld|parndorf|neusiedl am see|kittsee|mattersburg|heiligenkreuz im lafnitztal|deutschkreutz|nickelsdorf|kobersdorf|frauenkirchen|podersdorf|oberschutzen|rattersdorf|horitschon",
    "AT-9": r"wien|vienna",
    "AT-3": r"niederosterreich|lower austria|wiener neudorf|bruck an der leitha|schwechat|wiener neustadt|hennersdorf|maria lanzendorf|st[. ]*polten|baden bei wien",
    "AT-6": r"steiermark|styria|graz|furstenfeld|feldbach|hartberg|gleisdorf|fehring",
    "AT-4": r"oberosterreich|upper austria|linz|wels|steyr",
    "AT-5": r"salzburg|zell am see|saalfelden|bischofshofen",
}
ATS = {
    "BoschGroup": "Bosch", "Continental": "Continental",
    "ContinentalGroupSectorContiTech": "ContiTech", "SchwarzITKG1": "Schwarz / Lidl",
    "reweinternationaldienstleistungsgesellschaftmbh": "REWE Group Austria",
    "McDonaldsOesterreich": "McDonald’s Österreich", "McArthurGlenUKLtd1": "McArthurGlen",
    "HMGroup": "H&M", "DokaGroup": "Doka", "UmdaschGroup": "umdasch",
    "JYSK": "JYSK", "SikaAG": "Sika", "Eurofins": "Eurofins",
    "AccorHotel": "Accor", "Salomon": "Salomon", "IKEA": "IKEA",
}
SITE_OFFERS = {
    "reinemacher": ("Reinemacher", "AT", "takaritas", "https://www.reinemacher.at/partner.html",
                    "Takarítási és épületgondozási alvállalkozókat keresnek",
                    "A jelentkezéshez megfelelő osztrák vállalkozói engedélyt, tapasztalt, németül beszélő takarítókat és gyors helyettesítést kérnek."),
    "reinsan": ("Reinsan", "DE", "takaritas", "https://reinsan.de/partner-werden/",
                "Takarítási partnerként lehet jelentkezni", ""),
    "sveag": ("SVEAG", "DE", "takaritas", "https://sveag.de/partner-werden",
              "Takarítási megbízások alvállalkozóknak", ""),
}
SECTORS = {
    "takaritas": r"takarit|reinig|putzkraft|housekeep|cleaner|cleaning|zimmermadchen|nettoyage|limpieza|pulizi",
    "epites": r"epites|epite|kivitelez|burkolo|villanyszerel|acsmunka|hegeszt|komuves|bau(?!m\b)|zimmerer|dachdecker|tischler|maler|elektrik|installateur|construction|plumber|electrician|roof|carpenter|travaux|batiment|construccion|ediliz",
    "mezogazdasag": r"mezogazd|kert[eé]sz|allatgondoz|betakarit|landwirt|landarbeit|gartenbau|ernte|weinbau|farm|agri|horticultur",
    "gyartas": r"gyart|uzem|operator|gepkezel|gepsor|termeles|osszeszerel|produktion|fertigung|maschinenbedien|montage|produ[cç][ct]|manufactur|assembly|factory|ouvrier|obrabi",
    "kozvetites": r"munkakozvet|munkaer[oő] felvetel|personalvermitt|zeitarbeit|recruiter|staffing|recruitment|interim",
    "logisztika": r"raktar|logisz|komissio|lager|kommissionier|logist|warehouse|expedit|gabelstapler|targonca|sof[oő]r|fahrer|driver",
}
LANG_COUNTRY = {"AT": "de", "DE": "de", "HU": "hu", "FR": "fr", "IT": "it", "ES": "es", "PL": "pl",
                "NL": "nl", "PT": "pt", "CZ": "cs", "SK": "sk", "RO": "ro", "HR": "hr", "SI": "sl",
                "EE": "et", "BG": "bg", "GR": "el", "CY": "el", "LV": "lv", "LT": "lt", "SE": "sv",
                "FI": "fi", "DK": "da"}
CRAFT_BUILDING = "builder|construction|carpenter|roofing|roofer|electrician|plumber|hvac|painter|tiler|plasterer|floorer|scaffolder|stonemason|insulation"
AGRICULTURE = "winery|brewery|beekeeper|agricultural_machinery|agricultural_engines"
OSM_NAMES = r"bau|elektro|installat|reinig|hausbetreu|personalbereit|zeitarbeit|arbeitsvermitt|landwirt|agrar"


def clean(value, maximum=250):
    return " ".join(value.split())[:maximum] if isinstance(value, str) else ""


def fold(value):
    return "".join(letter for letter in unicodedata.normalize("NFKD", value.casefold())
                   if not unicodedata.combining(letter))


def classify(text):
    value = fold(text)
    return next((key for key, pattern in SECTORS.items() if re.search(pattern, value)), "egyeb")


def http(url, form=None, timeout=20):
    headers = {"User-Agent": "GyusziAppCenter/1.0 (+https://gyuszibocfoldi-hue.github.io/gyuszi-app-center/)",
               "Accept": "application/json,text/html;q=0.9,*/*;q=0.7"}
    body = urllib.parse.urlencode(form).encode() if form else None
    with urllib.request.urlopen(urllib.request.Request(url, body, headers), timeout=timeout) as response:
        data = response.read(8_000_001)
        if len(data) > 8_000_000:
            raise ValueError("Túl nagy válasz.")
        return data.decode(response.headers.get_content_charset() or "utf-8", errors="replace")


def safe_url(value):
    try:
        url = urllib.parse.urlsplit(clean(value, 900))
        if url.scheme in {"https", "http"} and url.hostname and not url.username and not url.password:
            return url.geturl()
    except ValueError:
        pass
    return ""


def day(value):
    try:
        return dt.date.fromisoformat(value[:10]).isoformat()
    except (TypeError, ValueError):
        return ""


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def save_json(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    tmp.replace(path)


def region_of(country, location):
    value = fold(location)
    for key, pattern in BORDER_PLACES.items():
        if key.startswith(country + "-") and re.search(r"\b(?:" + pattern + r")\b", value):
            return key
    return ""


def language_of(record, title, country):
    lang = record.get("language")
    if isinstance(lang, dict):
        lang = lang.get("code")
    code = clean(lang).lower().replace("_", "-").split("-")[0]
    if re.fullmatch(r"[a-z]{2}", code):
        return code
    if re.search(r"\b(?:operator|engineer|specialist|internship|development|accountant|supervisor|assistant|warehouse|team lead|technician)\b", title, re.I):
        return "en"
    return LANG_COUNTRY.get(country, "en")


def ats_rows(feed, identifier, label, today):
    result = []
    for record in feed["content"]:
        location = record.get("location") or {}
        country = clean(location.get("country"), 2).upper()
        title = clean(record.get("name"))
        uid = clean(record.get("id"), 50)
        if country not in EU or not title or not re.fullmatch(r"[\w-]{5,50}", uid):
            continue
        published = day(record.get("releasedDate"))
        if published > today:
            continue
        city = clean(location.get("city"), 80)
        source_region = clean(location.get("region"), 100)
        region = region_of(country, city + " " + source_region)
        sector = classify(title)
        match = re.search(r"alvallalkoz|subunternehm|nachunternehm|subcontractor|selbstandig|freelance|independent contractor", fold(title))
        lang = language_of(record, title, country)
        company = clean((record.get("company") or {}).get("name"), 100) or label
        employment = clean((record.get("typeOfEmployment") or {}).get("label"))
        if not employment:
            employment = clean((record.get("typeOfEmployment") or {}).get("id"))
        working_time = {
            "full-time": "Teljes munkaidő", "part-time": "Részmunkaidő", "temporary": "Ideiglenes",
            "intern": "Gyakornoki állás", "contract": "Szerződéses",
            "vollzeit": "Teljes munkaidő", "teilzeit": "Részmunkaidő",
        }.get(fold(employment).replace(" ", "-"), "")
        public_url = f"https://jobs.smartrecruiters.com/{identifier}/{uid}"
        result.append(dict(id=f"sr-{identifier.lower()}-{uid}", type="partner" if match else "job", sector=sector,
                           title=title, lang=lang, company=company, city=city, region=region,
                           regionText=source_region, country=country, url=public_url,
                           published=published, workingTime=working_time, source="Céges karrieroldal"))
    return result


def ats_board(identifier, label, today):
    rows = {}
    root = f"https://api.smartrecruiters.com/v1/companies/{identifier}/postings?"
    # Separate regional queries keep nearby roles visible even on large international boards.
    for country, pages in (("AT", 3), ("", 2)):
        for page in range(pages):
            params = {"limit": 100, "offset": 100 * page, "destination": "PUBLIC"}
            if country:
                params["country"] = country.lower()
            data = json.loads(http(root + urllib.parse.urlencode(params)))
            items = ats_rows(data, identifier, label, today)
            rows.update((row["id"], row) for row in items)
            if len(data["content"]) < 100 or 100 * (page + 1) >= data.get("totalFound", 0):
                break
    output = list(rows.values())
    return (sorted((row for row in output if row["region"] == "AT-1"), key=lambda row: row["published"], reverse=True)[:65]
            + sorted((row for row in output if row["region"] != "AT-1" and row["country"] == "AT"),
                     key=lambda row: (row["sector"] != "egyeb", row["published"]), reverse=True)[:45]
            + sorted((row for row in output if row["country"] != "AT"),
                     key=lambda row: (row["sector"] != "egyeb", row["published"]), reverse=True)[:32])


class VisibleText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.suppressed = 0
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style"}:
            self.suppressed += 1

    def handle_endtag(self, tag):
        if tag in {"script", "style"}:
            self.suppressed = max(0, self.suppressed - 1)

    def handle_data(self, data):
        if not self.suppressed:
            self.parts.append(data)


def direct_offer(key, source):
    company, country, sector, url, title_hu, summary = source
    parser = VisibleText()
    parser.feed(http(url))
    content = fold(" ".join(parser.parts))
    if not re.search(r"subunternehm|partner werden", content):
        return []
    return [dict(id=f"direct-{key}", type="partner", sector=sector, title=title_hu, titleHu=title_hu,
                 lang="hu", company=company, country=country, url=url, summaryHu=summary,
                 source="Céges partneroldal", standing=True)]


def partners():
    rows = []
    for source in collect_een():
        if source["country"] not in EU:
            continue
        # The existing EEN parser has already checked country, request direction and outsourcing terms.
        rows.append(dict(id=source["id"], type="partner", title=source["title"], lang="en",
                         country=source["country"], url=source["url"], sector=classify(source["title"]),
                         source="Enterprise Europe Network"))
    return rows


def update_entries(path, sources, now, section="sources"):
    old = read_json(path).get(section, {})
    current = {}
    with ThreadPoolExecutor(max_workers=6 if section == "sources" else 2) as pool:
        futures = {key: pool.submit(load) for key, load in sources.items()}
        for key, future in futures.items():
            entry = old.get(key, {})
            try:
                rows = future.result()
                current[key] = {"ok": True, "updated": now, "items": rows}
                print(f"{key}: {len(rows)} tétel", flush=True)
            except (ValueError, OSError, KeyError, TypeError) as error:
                print(f"{key}: {error}", flush=True)
                current[key] = {"ok": False, "updated": entry.get("updated"), "items": entry.get("items", [])}
    return current


def eligible_company(tags):
    name = tags.get("operator") or tags.get("name")
    return bool(name and (
        re.fullmatch(f"{CRAFT_BUILDING}|{AGRICULTURE}|cleaning", tags.get("craft", ""))
        or tags.get("industrial") in {"factory", "winery", "food", "metal", "manufacturing", "machinery", "automotive"}
        or tags.get("man_made") == "works"
        or tags.get("office") in {"employment_agency", "recruiting"}
        or tags.get("amenity") == "employment_agency"
        or (tags.get("office") in {"company", "yes"} and re.search(OSM_NAMES, fold(name)))
        or (tags.get("landuse") == "farmyard" and tags.get("operator") and (tags.get("website") or tags.get("contact:website")))
    ))


def osm_sector(tags, name):
    craft = tags.get("craft", "")
    if craft == "cleaning":
        return "takaritas"
    if re.fullmatch(CRAFT_BUILDING, craft):
        return "epites"
    if (re.fullmatch(AGRICULTURE, craft) or tags.get("industrial") == "winery"
            or tags.get("landuse") == "farmyard"):
        return "mezogazdasag"
    if tags.get("office") in {"employment_agency", "recruiting"} or tags.get("amenity") == "employment_agency":
        return "kozvetites"
    if tags.get("industrial") or tags.get("man_made") == "works":
        return "gyartas"
    value = fold(name)
    if re.search(r"reinig|hausbetreu|takarit", value):
        return "takaritas"
    if re.search(r"zeitarbeit|arbeitsvermitt|personalbereit|munkaero", value):
        return "kozvetites"
    if re.search(r"mezogazd|landwirt|agrar", value):
        return "mezogazdasag"
    return "epites"


def osm_rows(elements, region):
    seen = {}
    city_keys = ("addr:city", "addr:town", "addr:village", "addr:place")
    for element in elements:
        tags = element.get("tags") or {}
        name = clean(tags.get("operator") or tags.get("name"), 140)
        oid, kind = element.get("id"), element.get("type")
        if len(name) < 3 or not isinstance(oid, int) or kind not in {"node", "way", "relation"}:
            continue
        website = safe_url(tags.get("contact:website")) or safe_url(tags.get("website"))
        city = next((clean(tags[key], 80) for key in city_keys if tags.get(key)), "")
        street = clean(tags.get("addr:street"), 110)
        address = " ".join(filter(None, (street, clean(tags.get("addr:housenumber"), 24)))) if street else ""
        sector = osm_sector(tags, name)
        key = re.sub(r"[^a-z0-9]", "", fold(name)), fold(city)
        row = dict(id=f"osm-{kind}-{oid}", name=name, city=city, region=region,
                   country=region.split("-")[0], sector=sector, website=website,
                   address=address, url=f"https://www.openstreetmap.org/{kind}/{oid}")
        if key not in seen or (bool(website), bool(address)) > (bool(seen[key]["website"]), bool(seen[key]["address"])):
            seen[key] = row
    counts = defaultdict(int)
    results = []
    for row in sorted(seen.values(), key=lambda item: (not bool(item["website"]), not bool(item["city"]), fold(item["name"]))):
        if counts[row["sector"]] < (330 if row["sector"] == "epites" else 190):
            results.append(row)
            counts[row["sector"]] += 1
    return results


def companies_from_extract(filename, now):
    import osmium
    from shapely import wkb
    from shapely.geometry import Point
    from shapely.prepared import prep

    factory = osmium.geom.WKBFactory()

    class Extract(osmium.SimpleHandler):
        def __init__(self):
            super().__init__()
            self.places = []
            self.boundaries = defaultdict(list)

        def append(self, obj, kind, location):
            if location and location.valid() and eligible_company(obj.tags):
                self.places.append((location.lon, location.lat, {"id": obj.id, "type": kind, "tags": dict(obj.tags)}))

        def node(self, node):
            self.append(node, "node", node.location)

        def way(self, way):
            location = next((node.location for node in way.nodes if node.location.valid()), None)
            self.append(way, "way", location)

        def area(self, area):
            code = area.tags.get("ISO3166-2")
            if code in REGIONS and area.tags.get("boundary") == "administrative":
                try:
                    self.boundaries[code].append(wkb.loads(factory.create_multipolygon(area), hex=True))
                except (RuntimeError, ValueError) as error:
                    print(f"{code} határa: {error}", flush=True)

    extract = Extract()
    extract.apply_file(str(filename), locations=True)
    shapes = [(code, shape.bounds, prep(shape)) for code, geometries in extract.boundaries.items() for shape in geometries]
    places = defaultdict(list)
    for lon, lat, element in extract.places:
        point = Point(lon, lat)
        for code, (west, south, east, north), shape in shapes:
            if west <= lon <= east and south <= lat <= north and shape.covers(point):
                places[code].append(element)
                break
    if not places["AT-1"]:
        raise ValueError("A kivonatban nem található burgenlandi cég.")
    path = BASE / "companies.json"
    previous = read_json(path).get("regions", {})
    output = {}
    for code in REGIONS:
        rows = osm_rows(places[code], code)
        last = previous.get(code, {})
        output[code] = {"ok": bool(rows), "updated": now if rows else last.get("updated"),
                        "items": rows or last.get("items", [])}
        print(f"{code}: {len(rows)} cég", flush=True)
    save_json(path, {"schema": 1, "checked": now, "license": "ODbL-1.0", "regions": output})


def publish_jobs(now, skip_translation):
    path = BASE / "opportunities.json"
    previous = read_json(path)
    today = now[:10]
    tasks = {f"sr-{key}": lambda key=key, label=label: ats_board(key, label, today) for key, label in ATS.items()}
    tasks.update({key: lambda key=key, offer=offer: direct_offer(key, offer) for key, offer in SITE_OFFERS.items()})
    tasks["een"] = partners
    sources = update_entries(path, tasks, now)
    before = {row["id"]: row for source in previous.get("sources", {}).values() for row in source.get("items", [])}
    for entry in sources.values():
        for row in entry["items"]:
            old = before.get(row["id"], {})
            if row["title"] == old.get("title") and old.get("titleHu"):
                row["titleHu"] = old["titleHu"]
    if not skip_translation:
        from translate_titles import translate_titles
        translate_titles([row for entry in sources.values() for row in entry["items"]])
    save_json(path, {"schema": 1, "checked": now, "sources": sources})


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--osm-file", type=Path)
    parser.add_argument("--companies-only", action="store_true")
    parser.add_argument("--skip-translation", action="store_true")
    args = parser.parse_args()
    now = dt.datetime.now(TZ).isoformat(timespec="minutes")
    if args.osm_file:
        companies_from_extract(args.osm_file, now)
    if not args.companies_only:
        publish_jobs(now, args.skip_translation)


if __name__ == "__main__":
    main()
