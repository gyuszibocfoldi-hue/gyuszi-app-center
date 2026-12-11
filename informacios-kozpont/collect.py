import json, datetime as dt, urllib.request, xml.etree.ElementTree as ET, email.utils, concurrent.futures
from pathlib import Path
from zoneinfo import ZoneInfo
TZ=ZoneInfo('Europe/Budapest')
BASE=Path(__file__).parent
def fetch(a):
 c,n,u=a
 try:
  with urllib.request.urlopen(urllib.request.Request(u,headers={'User-Agent':'GyusziReader/5.0'}),timeout=12) as r: root=ET.fromstring(r.read(3000000))
  out=[]
  for x in root.findall('.//item'):
   try:
    d=email.utils.parsedate_to_datetime(x.findtext('pubDate',''))
    title=x.findtext('title','').strip()
    url=x.findtext('link','')
    if d.tzinfo and title and url.startswith('https://'):out.append(dict(title=title,url=url,source=n,category=c,published=d.isoformat()))
   except Exception:continue
  return out
 except Exception:return []
def main():
 now=dt.datetime.now(TZ)
 feeds=json.loads((BASE/'feeds.json').read_text())
 args=[(c,n,u) for c,fs in feeds.items() for n,u in fs]
 with concurrent.futures.ThreadPoolExecutor(max_workers=12) as p: results=list(p.map(fetch,args))
 path=BASE/'news.json'
 old=json.loads(path.read_text())
 editions=old.get('editions',[])
 rows=sorted([r for rr in results for r in rr],key=lambda r:dt.datetime.fromisoformat(r['published']),reverse=True)
 for hour in (6,20):
  slot=dt.datetime.combine(now.date(),dt.time(hour),TZ)
  if slot>now or any(e['slot']==slot.isoformat() for e in editions):continue
  start=slot-dt.timedelta(hours=24 if hour==6 else 14)
  seen=set(); items=[]
  for r in rows:
   if not start<dt.datetime.fromisoformat(r['published'])<=slot:continue
   key=r['title'].casefold()
   if key in seen:continue
   seen.add(key);items.append(r)
  if items:editions.append({'slot':slot.isoformat(),'groups':[{'title':r['title'],'items':[r]} for r in items[:100]]})
 path.write_text(json.dumps({'updated':now.isoformat(),'configured':len(args),'working':sum(bool(x) for x in results),'editions':sorted(editions,key=lambda e:e['slot'],reverse=True)[:28]},ensure_ascii=False))
if __name__=='__main__':main()
