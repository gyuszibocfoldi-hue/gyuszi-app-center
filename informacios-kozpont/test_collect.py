import datetime as dt
import io
import json
import unittest
from collections import Counter
from pathlib import Path
from unittest.mock import patch

import collect


def row(title, source="example.hu", number=0, category="Hazai", hour=5, description=""):
    return {
        "title": title,
        "url": f"https://{source}/news/{number}",
        "source": source,
        "category": category,
        "published": dt.datetime(2026, 12, 11, hour, tzinfo=collect.TZ).isoformat(),
        "description": description,
    }


class NewsSelectionTests(unittest.TestCase):
    def test_content_overrides_feed_and_uses_summary(self):
        examples = {
            "Megszavazta a csomagot az Európai Parlament": "Uniós",
            "Bejelentette a jegybank az új kamatot": "Gazdaság",
            "Meteorologists issue a heatwave warning": "Időjárás",
            "NATO announces military exercises": "Katonai",
            "Közzétették a választás eredményét": "Politika",
            "Újra megnyílt a színház Oroszországban": "Nemzetközi",
            "Az olimpiai döntőben győzött a magyar válogatott": "Sport",
            "Új megállót kapott a villamos": "Hazai",
        }
        for title, expected in examples.items():
            with self.subTest(title=title):
                self.assertEqual(collect.classify(title, "", "Hazai", "example.hu")[0], expected)
        self.assertEqual(collect.classify(
            "Fontos bejelentés", "Emelte az alapkamatot a jegybank.", "Hazai", "example.hu"
        )[0], "Gazdaság")
        self.assertIsNone(collect.classify("Átigazolás a helyi focicsapatban", "", "Sport", "example.hu")[0])
        self.assertIsNone(collect.classify("Így edz a válogatott kézilabdázó", "", "Hazai", "example.hu")[0])

    def test_feeds_are_unique(self):
        config = json.loads((Path(collect.__file__).parent / "feeds.json").read_text(encoding="utf-8"))
        urls = [url for feeds in config.values() for _, url in feeds]
        self.assertEqual(set(config), set(collect.CATEGORIES))
        self.assertEqual(len(urls), len(set(urls)))

    @patch("collect.urllib.request.urlopen")
    def test_rss_uses_publisher_and_removes_suffix(self, urlopen):
        xml = """<rss><channel>
          <item><title>Bejelentette a jegybank az új kamatot - HVG</title>
          <link>https://news.google.com/rss/articles/DOC?oc=5</link>
          <pubDate>Fri, 11 Dec 2026 04:00:00 GMT</pubDate>
          <source url="https://www.hvg.hu/">HVG</source></item>
          <item><title>- ATV.hu</title><link>https://example.hu/no-title</link>
          <pubDate>Fri, 11 Dec 2026 04:00:00 GMT</pubDate></item>
          <item><title>Hibás dátum</title><link>https://example.hu/no-date</link>
          <pubDate>broken</pubDate></item>
          </channel></rss>"""
        urlopen.return_value = io.BytesIO(xml.encode())
        rows = collect.fetch(("Hazai", "site-feed.hu", "https://news.google.com/rss/search"))
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["source"], "hvg.hu")
        self.assertEqual(rows[0]["title"], "Bejelentette a jegybank az új kamatot")

    def test_deduplicates_urls_and_headlines_across_sections(self):
        first = row("Zápor után lezárták a megyei főutat", "one.hu")
        second = row("Zapor utan lezartak a megyei foutat!", "two.hu", category="Uniós")
        third = dict(first, title="Ugyanaz a hír más címmel", url=first["url"] + "?utm_source=rss#top")
        groups = collect.group_stories([first, second, third])
        self.assertEqual(len(groups), 1)
        self.assertEqual({item["source"] for item in groups[0]["items"]}, {"one.hu", "two.hu"})
        self.assertNotEqual(collect.canonical_url(first["url"] + "?id=123"), collect.canonical_url(first["url"]))

    def test_near_duplicates_keep_distinct_figures_and_scores(self):
        titles = (
            "Az új út miatt lezárták a parkoló 200 helyét",
            "Lezárták a parkoló 200 helyét az új út miatt a belvárosban",
            "Lezárták a parkoló 300 helyét az új út miatt a külvárosban",
            "Kikapott a Fradi Poznanban 2–1-re",
            "2-1-re verte a Poznan a Ferencvárost",
            "3-0-ra verte a Poznan a Ferencvárost",
        )
        groups = collect.group_stories([row(t, f"site{i}.hu") for i, t in enumerate(titles)])
        self.assertEqual(sorted(len(group["items"]) for group in groups), [1, 1, 2, 2])

    def test_busy_section_leaves_room_for_small_sections_and_other_sources(self):
        rows = [row(f"Iskolai hír a {1000 + i} számú kerületből", number=i) for i in range(25)]
        rows += [row(f"Új óvoda nyílt itt: {i}", f"local{i}.hu") for i in range(6)]
        rows += [
            row("Újabb zivatar érkezik holnap", "weather.hu"),
            row("Az Európai Bizottság támogatást hirdetett", "eu.hu"),
        ]
        groups = collect.select_stories(rows)
        self.assertEqual(Counter(group["category"] for group in groups),
                         {"Hazai": collect.SECTION_LIMIT, "Uniós": 1, "Időjárás": 1})
        domestic_sources = {group["items"][0]["source"] for group in groups if group["category"] == "Hazai"}
        self.assertEqual(len(domestic_sources), 7)

    def test_existing_edition_is_recategorized_without_changing_the_timestamp(self):
        item = row("Kamatot emelt a jegybank - Hírlap")
        item["url"] = "https://news.google.com/rss/articles/DOC?oc=5"
        data = {"updated": "original", "editions": [{
            "slot": "2026-12-11T06:00:00+01:00", "groups": [{"title": item["title"], "items": [item]}],
        }]}
        collect.migrate_editions(data, {})
        first_pass = json.dumps(data)
        collect.migrate_editions(data, {})
        self.assertEqual(first_pass, json.dumps(data))
        self.assertEqual(data["updated"], "original")
        self.assertEqual(data["editions"][0]["groups"][0]["category"], "Gazdaság")
        self.assertEqual(data["editions"][0]["groups"][0]["title"], "Kamatot emelt a jegybank")

    def test_morning_and_evening_do_not_overlap_even_on_dst_change(self):
        now = dt.datetime(2026, 3, 29, 20, 8, tzinfo=collect.TZ)
        morning, evening = collect.edition_windows(now)
        self.assertEqual(morning[0].hour, 20)
        self.assertEqual(morning[1], evening[0])
        self.assertEqual(morning[0].utcoffset(), dt.timedelta(hours=1))
        self.assertEqual(morning[1].utcoffset(), dt.timedelta(hours=2))
        now = dt.datetime(2026, 12, 11, 20, 8, tzinfo=collect.TZ)
        morning_row = row("Átadták a megújult postát", number=10, hour=6)
        evening_row = row("Megnyílt az új helyi könyvtár", number=11, hour=7)
        data = {}
        collect.add_editions(data, [morning_row, evening_row], now)
        collect.add_editions(data, [morning_row, evening_row], now)
        self.assertEqual([e["groups"][0]["title"] for e in data["editions"]],
                         [evening_row["title"], morning_row["title"]])


if __name__ == "__main__":
    unittest.main()
