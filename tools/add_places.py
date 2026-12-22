# Adds new places to data.js from a pipe-separated list. Used for the Dec 2026 city expansion.
# Line: city|id|name|subtitle|category|type|lat|lng|src|...
#   src U: U|<unsplash base url>
#   src C: C|<commons file name with underscores>|<width>|<licence>|<author>
import json, sys, hashlib, urllib.parse
t = open('data.js').read(); s = t.index('{'); e = t.rindex('}')
D = json.loads(t[s:e + 1])
have = {sp['id'] for c in D['cities'].values() for sp in c['spots']}
n = 0
for line in open(sys.argv[1]).read().strip().split('\n'):
    if not line.strip() or line.startswith('#'): continue
    f = line.split('|')
    city, pid, name, sub, cat, typ, lat, lng, src = f[:9]
    assert pid not in have, pid
    sp = {"id": pid, "name": name, "subtitle": sub, "category": cat, "lat": float(lat), "lng": float(lng), "type": typ}
    if src == 'U':
        sp["image"] = f[9] + "?auto=format&fit=crop&w=800&q=80"
    else:
        fn, w, lic, by = f[9], int(f[10]), f[11], f[12]
        h = hashlib.md5(fn.encode()).hexdigest(); q = urllib.parse.quote(fn, safe="(),'!*-._~&")
        base = "https://upload.wikimedia.org/wikipedia/commons"
        sp["image"] = f"{base}/thumb/{h[0]}/{h[:2]}/{q}/960px-{q}" if w > 960 else f"{base}/{h[0]}/{h[:2]}/{q}"
        sp["credit"] = {"by": by, "lic": lic, "page": "https://commons.wikimedia.org/wiki/File:" + q}
        with open('tools/commons-photos.txt', 'a') as cp: cp.write(f"{pid}|{fn}|{w}|{lic}|{by}\n")
    # keep the type order: sights, then the rest, new places after existing ones of the same type
    spots = D['cities'][city]['spots']
    idx = max([i for i, x in enumerate(spots) if x['type'] == typ], default=len(spots) - 1) + 1
    spots.insert(idx, sp); have.add(pid); n += 1
open('data.js', 'w').write(t[:s] + json.dumps(D, ensure_ascii=False, indent=2) + t[e + 1:])
print("added", n)
