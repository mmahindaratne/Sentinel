#!/usr/bin/env python3
"""Write assets/feed.json from the Substack and YouTube feeds. Run at build time or from cron."""
import email.utils, json, pathlib, re, urllib.request, xml.etree.ElementTree as ET

SUBSTACK = "https://mahenmahindaratne.substack.com/feed"
YOUTUBE_PAGE = "https://www.youtube.com/@7thGenClassics-00"
YOUTUBE_CHANNEL_ID = ""  # set this (starts with "UC") if auto-detection fails
OUT = pathlib.Path(__file__).resolve().parent.parent / "assets" / "feed.json"
ATOM = "{http://www.w3.org/2005/Atom}"


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "portfolio-feed/1.0"})
    with urllib.request.urlopen(req, timeout=20) as res:
        return res.read()


def substack(xml):
    for item in ET.fromstring(xml).iter("item"):
        date = email.utils.parsedate_to_datetime(item.findtext("pubDate")).date().isoformat()
        yield {"source": "Substack", "title": item.findtext("title"), "url": item.findtext("link"), "date": date}


def youtube(xml):
    for e in ET.fromstring(xml).iter(ATOM + "entry"):
        yield {"source": "YouTube", "title": e.findtext(ATOM + "title"),
               "url": e.find(ATOM + "link").get("href"), "date": e.findtext(ATOM + "published")[:10]}


def youtube_feed():
    cid = YOUTUBE_CHANNEL_ID
    if not cid:
        cid = re.search(r'channel_id=(UC[\w-]{22})', get(YOUTUBE_PAGE).decode("utf-8", "replace")).group(1)
    return get("https://www.youtube.com/feeds/videos.xml?channel_id=" + cid)


def main():
    items = []
    for name, load in (("Substack", lambda: substack(get(SUBSTACK))), ("YouTube", lambda: youtube(youtube_feed()))):
        try:
            items += list(load())[:3]
        except Exception as exc:  # one source failing should not drop the other
            print(f"{name} skipped: {exc}")
    if not items:
        raise SystemExit("No items fetched; keeping the existing feed.json")
    items.sort(key=lambda i: i["date"], reverse=True)
    OUT.write_text(json.dumps({"items": items}, ensure_ascii=False), encoding="utf-8")
    print(f"wrote {len(items)} items")


if __name__ == "__main__":
    main()
