import argparse
import datetime as dt
import email.utils
import json
import re
import unicodedata
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
from pathlib import Path
from zoneinfo import ZoneInfo

BASE = Path(__file__).parent
TZ = ZoneInfo("Europe/Budapest")
CATEGORIES = ("Hazai", "Uniós", "Nemzetközi", "Gazdaság", "Katonai", "Politika", "Sport", "Időjárás")
EDITION_HOURS = (6, 20)
SECTION_LIMIT = 12
SOURCE_LIMIT = 3


def pattern(terms):
    # A trailing * allows inflected forms without matching inside another word.
    alternatives = [
        re.escape(term.rstrip("*")) + (r"\w*" if term.endswith("*") else "")
        for term in terms.split("|")
    ]
    return re.compile(r"\b(?:" + "|".join(alternatives) + r")\b")


# Match accent-folded Hungarian titles and the English/German used by foreign feeds.
MAJOR_SPORT = pattern(
    "olimpia*|olimpiai*|olympic*|paralimpia*|paralympic*|vilagbajnok*|world cup|"
    "europa bajnok*|europa liga*|europa league|bajnokok ligaja*|champions league|"
    "kezilabda eb*|kezi eb*|nemzetek ligaja|vilagkupa*|grand slam|wimbledon|forma 1|formula 1|"
    "f1|super bowl|nba finals|bundesliga|premier league"
)
TOPICS = {
    "Időjárás": pattern(
        "idojaras*|meteorolog*|idojarasi riasztas*|ozonviz*|fagyriado*|kanikula*|"
        "jegeso*|havazas*|zivatar*|hidegfront*|melegfront*|onos eso*|hokod*|"
        "homerseklet*|hovihar*|viharjelzes*|szelvihar*|arviz*|weather|snowstorm*|"
        "forecast*|heatwave*|blizzard*|hochwasser*|wetter*|unwetter*|schnee*"
    ),
    "Katonai": pattern(
        "honvedseg*|honvedelmi*|katonai*|hadosztaly*|hadgyakorlat*|legicsapas*|"
        "hadsereg*|legvedel*|harckocsi*|tuzszunet*|fegyverszunet*|haboru*|"
        "nato|raketatamadas*|frontvonal*|airstrike*|ceasefire*|military|troops|"
        "missile*|army|bundeswehr|luftangriff*|waffenruhe*|krieg*"
    ),
    "Uniós": pattern(
        "eu|eu s|eu ban|unios*|europai unio*|europai bizottsag*|europai tanacs*|"
        "europai parlament*|ep kepviselo*|europai kozosseg*|ursula von der leyen|"
        "european union|european commission|european council|european parliament|eu gipfel"
    ),
    "Sport": MAJOR_SPORT,
    "Gazdaság": pattern(
        "gazdasag*|inflacio*|tozsde*|arfolyam*|jegybank*|kamat*|gdp|beruhazas*|"
        "befektet*|vallalkozas*|milliard*|forint*|adokulcs*|vagyonado*|"
        "reszveny*|adoemeles*|adossag*|economic*|stock market*|interest rate*|"
        "central bank*|inflation*|economy|wirtschaft*|borse*|konjunktur*|leitzins*"
    ),
    "Politika": pattern(
        "politika*|valasztas*|parlament*|orszaggyules*|kepviselo*|kormany*|"
        "miniszter*|allamtitkar*|fidesz*|tisza part*|magyar peter*|orban viktor*|"
        "ellenzek*|nepszavazas*|election*|government*|prime minister*|"
        "president*|bundestag*|regierung*|kanzler*|wahl*"
    ),
    "Nemzetközi": pattern(
        "oroszorszag*|ukrajna*|kinai*|kina*|amerikai*|egyesult allamok*|izrael*|"
        "gaza*|kozel kelet*|del korea*|ausztri*|franciaorszag*|nemetorszag*|"
        "lengyelorszag*|horvatorszag*|romani*|united states|russia*|ukraine*|"
        "china|austria*|germany|france|united kingdom|grossbritannien"
    ),
}
SPORT_CONTEXT = pattern(
    "sport|nemzetisport|labdarug*|foci*|kezilabd*|kezicsapat*|kosarlabd*|"
    "tenisz*|gol|golt*|gollal|golos*|fradi*|ferencvaros*|ftc|psg|"
    "merkozes*|meccs*|rangado*|atigazol*|futball*|football*|soccer*|handball*|"
    "championship*|tennis*|si vilagkupa*"
)
COMPETITION_RESULT = pattern(
    "nyert*|verte|gyozelem*|vereseg*|kikapott*|kapott ki|utotte ki|legyozte|elbukott*|"
    "egyenlit*|tovabbjut*|donto*|golt*|won|wins|beat*|defeat*|final"
)
TOP_TEAM = pattern("fradi*|ferencvaros*|ftc*|veszprem*|psg|valogatott*")
SPORT_RECORD = pattern("vilagcsucs*|world record")
TEAMS = {
    "ferencvaros": pattern("fradi*|ferencvaros*|ftc*"),
    "lech poznan": pattern("lech poznan*|poznan*"),
    "veszprem": pattern("veszprem*"),
    "psg": pattern("psg|paris saint germain|parizsi*|parizsban"),
}
LEADERS = {
    "von der leyen": pattern("ursula von der leyen|von der leyen"),
    "netanjahu": pattern("netanjahu*|netanyahu*"),
}
LEAVING_OFFICE = pattern(
    "vonul vissza|visszavonul*|nem indul el ujra|nem vallal ujabb ciklust|"
    "befejezi|tavozik a hatalombol|tavozik a bizottsag*|veget ert"
)
NON_STORY = re.compile(
    r"^(?:hirek rolunk|(?:\w+ )*(?:cimke oldal|archives page)\b|"
    r"elemzes percre percre felallas\b|(?:cm )?\d{3,6} \d{2} (?:\d|add\b|corr?\b)|"
    r"[a-z]{2} eur lex\b)"
)
TRACKING_PARAMS = {"fbclid", "gclid", "oc", "ved"}
STOP_WORDS = set(
    "a az egy es is hogy de meg nem mar mint uj volt van lett lesz ma ami amely "
    "szerint utan alatt miatt igy itt el ki be to the a an in on for and of at "
    "von der die das mit ein und nach den im ze".split()
)
WORD_ENDING = re.compile(r"^(\w{4,})(?:ban|ben|nak|nek|kent|bol|tol|rol|hez|hoz|nal|nel|ert)$")


def folded(value):
    plain = unicodedata.normalize("NFKD", value.casefold())
    return " ".join(re.findall(r"[a-z0-9]+", "".join(c for c in plain if not unicodedata.combining(c))))


class TextExtractor(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []

    def handle_data(self, data):
        self.parts.append(data)


def plain_text(value):
    parser = TextExtractor()
    parser.feed(value)
    parser.close()
    return " ".join(" ".join(parser.parts).split())


def clean_title(title, google=False):
    title = plain_text(title)
    if google:
        # Google News appends the publisher after the last spaced hyphen.
        title = "" if title.startswith(("- ", "| - ")) else title.rsplit(" - ", 1)[0]
    return title.strip(" -–—|")


def canonical_url(url):
    try:
        parts = urllib.parse.urlsplit(url)
        if parts.scheme != "https" or not parts.hostname or parts.username or parts.password:
            return None
        if parts.hostname == "news.google.com" and "/articles/" in parts.path:
            return ("news.google.com", parts.path.split("/articles/", 1)[1].rstrip("/"), ())
        query = tuple(sorted(
            (key, value)
            for key, value in urllib.parse.parse_qsl(parts.query, keep_blank_values=True)
            if not key.lower().startswith("utm_") and key.lower() not in TRACKING_PARAMS
        ))
        site = parts.hostname.removeprefix("www.")
        if parts.port not in (None, 443):
            site += f":{parts.port}"
        return (site, parts.path.rstrip("/"), query)
    except ValueError:
        return None


def classify(title, description, fallback, source):
    headline = folded(title)
    summary = folded(description)
    if summary.startswith(headline):
        summary = summary[len(headline):]
    scores = {
        category: 3 * len(set(rule.findall(headline))) + len(set(rule.findall(summary)))
        for category, rule in TOPICS.items()
    }
    # International geography is a weaker signal than a specific subject.
    scores["Nemzetközi"] = min(2, scores["Nemzetközi"])
    important_sport = scores["Sport"] > 0
    sport_context = SPORT_CONTEXT.search(headline)
    # A result featuring a recognized top-flight team can also be significant.
    if sport_context and (SPORT_RECORD.search(headline) or
                          (COMPETITION_RESULT.search(headline) and TOP_TEAM.search(headline))):
        scores["Sport"] = max(3, scores["Sport"])
        important_sport = True
    if important_sport and (sport_context or MAJOR_SPORT.search(headline)):
        scores["Sport"] += 2
    elif sport_context or fallback == "Sport":
        return None, 0
    else:
        scores["Sport"] = 0

    category = max(scores, key=scores.get)
    if scores[category]:
        return category, scores[category]
    if source == "katasztrofavedelem.hu":
        return "Hazai", 0
    if source in {"euronews.com", "politico.eu"}:
        return "Nemzetközi", 0
    return (fallback if fallback in CATEGORIES else "Hazai"), 0


def fetch(feed):
    category, source, url = feed
    try:
        request = urllib.request.Request(url, headers={"User-Agent": "GyusziReader/6.0"})
        with urllib.request.urlopen(request, timeout=12) as response:
            root = ET.fromstring(response.read(3_000_000))
    except (OSError, ET.ParseError, ValueError) as error:
        print(f"{source}: {error}")
        return []

    rows = []
    google = urllib.parse.urlsplit(url).hostname == "news.google.com"
    for item in root.findall(".//item"):
        try:
            published = email.utils.parsedate_to_datetime(item.findtext("pubDate", ""))
        except (TypeError, ValueError):
            continue
        title = clean_title(item.findtext("title", ""), google)
        link = item.findtext("link", "").strip()
        if not published.tzinfo or not title or not canonical_url(link):
            continue
        publisher = item.find("source")
        if publisher is not None:
            publisher_url = canonical_url(publisher.get("url", ""))
        else:
            publisher_url = None
        description = plain_text(item.findtext("description", ""))[:500]
        # A Google RSS description often contains only the title and publisher.
        if google and len(folded(description).split()) <= len(folded(title).split()) + 4:
            description = ""
        row = dict(title=title, url=link, source=publisher_url[0] if publisher_url else source,
                   category=category, published=published.isoformat(), description=description)
        rows.append(row)
    return rows


def title_words(key):
    words = [WORD_ENDING.sub(r"\1", word) for word in key.split() if word not in STOP_WORDS]
    aliases = {"fradi": "ferencvaros", "ftc": "ferencvaros", "ftcnek": "ferencvaros"}
    return {aliases.get(word, word) for word in words}


def event_key(title, headline, category):
    if category == "Sport" and COMPETITION_RESULT.search(headline):
        teams = tuple(name for name, rule in TEAMS.items() if rule.search(headline))
        if len(teams) == 2:
            # Keep different match scores distinct when the headlines include them.
            score = re.search(r"\b(\d{1,2})\s*[-:–]\s*(\d{1,2})(?!\d|\s*[-:–]\s*\d)", title)
            if score:
                return ("match", *teams), tuple(sorted(map(int, score.groups())))
            return ("match", *teams), ()
    if category in ("Uniós", "Politika") and LEAVING_OFFICE.search(headline):
        leaders = tuple(name for name, rule in LEADERS.items() if rule.search(headline))
        if len(leaders) == 1:
            return ("departure", leaders[0]), ()
    return None, ()


def group_stories(rows):
    groups, words_by_group, scores = [], [], []
    url_index, title_index = {}, {}
    word_index, event_index = {}, {}

    for row in sorted(rows, key=lambda item: dt.datetime.fromisoformat(item["published"]), reverse=True):
        title = row["title"]
        key = folded(title)
        url_key = canonical_url(row["url"])
        if not url_key or len(key) < 5 or NON_STORY.match(key):
            continue
        category, score = classify(title, row.get("description", ""), row["category"], row["source"])
        if category is None:
            continue
        signature, match_score = event_key(title, key, category)
        index = url_index.get(url_key, title_index.get(key))
        if index is None and signature:
            index = next((candidate for candidate, known in event_index.get(signature, {}).items()
                          if not match_score or not known or known == match_score), None)
        words = title_words(key)
        if index is None and len(words) >= 4:
            candidates = Counter(index for word in words for index in word_index.get(word, ()))
            numbers = {word for word in words if word.isdigit()}
            for candidate, shared in sorted(candidates.items(), key=lambda pair: (-pair[1], pair[0])):
                if shared < 4:
                    break
                previous = words_by_group[candidate]
                previous_numbers = {word for word in previous if word.isdigit()}
                if numbers and previous_numbers and numbers != previous_numbers:
                    continue
                if shared / len(words | previous) >= 0.64:
                    index = candidate
                    break

        if index is None:
            index = len(groups)
            groups.append(dict(title=title, category=category, items=[]))
            scores.append(score)
            words_by_group.append(words)
            for word in sorted(words):
                word_index.setdefault(word, []).append(index)
        group = groups[index]
        if signature:
            matches = event_index.setdefault(signature, {})
            if match_score or index not in matches:
                matches[index] = match_score
        if score > scores[index]:
            group["category"] = category
            scores[index] = score
        duplicate_link = url_key in url_index
        url_index[url_key] = title_index[key] = index
        if not duplicate_link and all(item["source"] != row["source"] for item in group["items"]):
            group["items"].append({field: row[field] for field in ("title", "url", "source", "published")})

    for group in groups:
        for item in group["items"]:
            item["category"] = group["category"]
    return groups


def select_stories(rows):
    by_category = {category: [] for category in CATEGORIES}
    for group in group_stories(rows):
        by_category[group["category"]].append(group)

    selected = []
    for groups in by_category.values():
        source_counts = Counter()
        preferred, reserve = [], []
        for group in groups:
            source = group["items"][0]["source"]
            if source_counts[source] < SOURCE_LIMIT:
                preferred.append(group)
                source_counts[source] += 1
            else:
                reserve.append(group)
        section = (preferred + reserve)[:SECTION_LIMIT]
        selected.extend(sorted(section, key=lambda group: dt.datetime.fromisoformat(
            group["items"][0]["published"]), reverse=True))
    return selected


def migrate_editions(data, source_categories):
    for edition in data.get("editions", []):
        if all("category" in group for group in edition["groups"]):
            continue
        rows = []
        for group in edition["groups"]:
            for item in group["items"]:
                google = urllib.parse.urlsplit(item["url"]).hostname == "news.google.com"
                rows.append(dict(item, title=clean_title(item["title"], google),
                                 category=source_categories.get(item["source"], item["category"])))
        edition["groups"] = select_stories(rows)


def edition_windows(now):
    dates = (now.date() - dt.timedelta(days=2), now.date() - dt.timedelta(days=1), now.date())
    slots = [dt.datetime.combine(day, dt.time(hour), TZ) for day in dates for hour in EDITION_HOURS]
    windows = [(start, end) for start, end in zip(slots, slots[1:]) if end <= now]
    return windows[-2:]


def add_editions(data, rows, now):
    editions = data.setdefault("editions", [])
    existing = {dt.datetime.fromisoformat(edition["slot"]) for edition in editions}
    dated_rows = [(dt.datetime.fromisoformat(row["published"]), row) for row in rows]
    for start, slot in edition_windows(now):
        if slot in existing:
            continue
        groups = select_stories(row for timestamp, row in dated_rows if start < timestamp <= slot)
        if groups:
            editions.append(dict(slot=slot.isoformat(), groups=groups))
    data["editions"] = sorted(editions, key=lambda edition: dt.datetime.fromisoformat(
        edition["slot"]), reverse=True)[:28]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--reclassify", action="store_true", help="Update stored editions without fetching feeds")
    options = parser.parse_args()
    feeds = json.loads((BASE / "feeds.json").read_text(encoding="utf-8"))
    args = [(category, name, url) for category, sources in feeds.items() for name, url in sources]
    path = BASE / "news.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    migrate_editions(data, {name: category for category, name, _ in args})
    if not options.reclassify:
        now = dt.datetime.now(TZ)
        with ThreadPoolExecutor(max_workers=12) as pool:
            results = list(pool.map(fetch, args))
        working = sum(bool(rows) for rows in results)
        if not working:
            raise SystemExit("Egyetlen hírforrás sem adott feldolgozható cikket.")
        add_editions(data, (row for result in results for row in result), now)
        data.update(updated=now.isoformat(), configured=len(args), working=working)
        print(f"Működő csatornák: {working}/{len(args)}")

    output = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    if path.read_text(encoding="utf-8") != output:
        temp = path.with_suffix(".tmp")
        temp.write_text(output, encoding="utf-8", newline="\n")
        temp.replace(path)


if __name__ == "__main__":
    main()
