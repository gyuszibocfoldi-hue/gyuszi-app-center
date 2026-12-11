import datetime as dt
import email.utils
import json
import re
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

BASE = Path(__file__).parent
WHO = "https://www.who.int/emergencies/disease-outbreak-news/item/"


def request(url):
    req = urllib.request.Request(url, headers={"User-Agent": "GyusziVeszfigyelo/1.0"})
    with urllib.request.urlopen(req, timeout=15) as response:
        return response.read(1_000_000)


def at_utc(value):
    return value.astimezone(dt.timezone.utc).isoformat() if value and value.tzinfo else None


def rss_items(body):
    root = ET.fromstring(body)
    channel = root.find("channel")
    if channel is None:
        raise ValueError("Hiányzó RSS-csatorna")
    rows = []
    for entry in channel.findall("item"):
        title = entry.findtext("title", "").strip()
        link = urllib.parse.urljoin("https://www.katasztrofavedelem.hu/", entry.findtext("link", "").strip())
        parts = urllib.parse.urlsplit(link)
        if parts.hostname != "katasztrofavedelem.hu" and not (
            parts.hostname and parts.hostname.endswith(".katasztrofavedelem.hu")
        ):
            continue
        link = parts._replace(scheme="https").geturl()
        try:
            date = at_utc(email.utils.parsedate_to_datetime(entry.findtext("pubDate", "")))
        except (ValueError, TypeError):
            continue
        if title and date:
            rows.append(dict(title=title, url=link, date=date))
    return rows


def who_items(body):
    rows = []
    for entry in json.loads(body)["value"]:
        code = entry["ItemDefaultUrl"].strip("/")
        if not re.fullmatch(r"\d{4}-DON\d+", code, re.IGNORECASE):
            continue
        date = at_utc(dt.datetime.fromisoformat(entry["PublicationDate"]))
        if date and entry["Title"]:
            rows.append(dict(title=entry["Title"], url=WHO + code, date=date))
    return rows


def earthquake_items(body):
    rows = []
    for feature in json.loads(body)["features"]:
        item = feature["properties"]
        if (item.get("type") != "earthquake" or not isinstance(item.get("mag"), (int, float)) or
                not re.fullmatch(r"https://earthquake\.usgs\.gov/earthquakes/eventpage/[a-z0-9]+",
                                 item.get("url", ""))):
            continue
        date = dt.datetime.fromtimestamp(item["time"] / 1000, dt.timezone.utc).isoformat()
        rows.append(dict(title=item.get("place") or "Ismeretlen helyszín", url=item["url"],
                         date=date, magnitude=item["mag"]))
    return rows


WHO_QUERY = urllib.parse.urlencode({
    "$select": "Title,PublicationDate,ItemDefaultUrl",
    "$orderby": "PublicationDate desc", "$top": 12,
})
FEEDS = (
    ("vesz", "https://www.katasztrofavedelem.hu/10466/RSS_VESZ", rss_items, 8),
    ("who", "https://www.who.int/api/hubs/diseaseoutbreaknews?" + WHO_QUERY, who_items, 5),
    ("earthquake", "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson",
     earthquake_items, 6),
)


def fetch(feed):
    name, url, parser, count = feed
    rows = sorted(parser(request(url)), key=lambda item: item["date"], reverse=True)
    distinct = {}
    for row in rows:
        distinct.setdefault((row["url"], row["title"]), row)
    return list(distinct.values())[:count]


def check(feed):
    try:
        rows = fetch(feed)
        print(f"{feed[0]}: {len(rows)} közlemény")
        return rows
    except (OSError, KeyError, TypeError, ValueError, ET.ParseError) as error:
        print(f"{feed[0]}: {error}")
        return None


def main():
    path = BASE / "safety-data.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    now = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(check, FEEDS))
    for feed, rows in zip(FEEDS, results):
        entry = data.setdefault(feed[0], {})
        entry.update(checked=now, available=rows is not None)
        if rows is not None:
            entry.update(updated=now, items=rows)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temp.replace(path)


if __name__ == "__main__":
    main()
