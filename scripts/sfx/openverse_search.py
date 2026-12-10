#!/usr/bin/env python3
"""Search Openverse for openly licensed sound effects (CC0 / CC BY, Freesound by default).

    python3 scripts/sfx/openverse_search.py "referee whistle" "crowd cheer" --out /tmp/ov

Writes one JSON file per query with title, creator, licence, landing page and the
direct audio URL, and prints a short summary. Anonymous use is rate limited by
Openverse (per IP, so shared networks run out quickly); the script waits out short
throttles and stops on long ones. For higher limits register a free Openverse API
application and put its access token in the OPENVERSE_TOKEN environment variable;
never commit the token or put it in frontend code.
"""
import argparse, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request

FIELDS = ['id', 'title', 'creator', 'license', 'license_version', 'license_url', 'foreign_landing_url',
          'url', 'filetype', 'duration', 'source', 'attribution', 'filesize']

def search(query, licenses, source, page_size):
    params = {'q': query, 'license': licenses, 'page_size': page_size}
    if source:
        params['source'] = source
    url = 'https://api.openverse.org/v1/audio/?' + urllib.parse.urlencode(params)
    headers = {'User-Agent': 'unmatch-sfx-search/1.0'}
    token = os.environ.get('OPENVERSE_TOKEN')
    if token:
        headers['Authorization'] = 'Bearer ' + token
    for _ in range(6):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=40) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            body = e.read().decode('utf8', 'replace')
            if e.code != 429:
                raise SystemExit(f'{query}: HTTP {e.code} {body[:200]}')
            m = re.search(r'in (\d+) seconds', body)
            wait = int(m.group(1)) + 5 if m else 60
            if wait > 3600:
                raise SystemExit(f'{query}: Openverse throttled this IP for {wait} s; try later or set OPENVERSE_TOKEN')
            print(f'{query}: throttled, waiting {wait} s', flush=True)
            time.sleep(wait)
    raise SystemExit(f'{query}: gave up after repeated throttling')

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('queries', nargs='+')
    ap.add_argument('--out', default='.', help='directory for the JSON results')
    ap.add_argument('--license', default='cc0,by', help='Openverse licence filter (default cc0,by)')
    ap.add_argument('--source', default='freesound', help="Openverse source filter ('' for all)")
    ap.add_argument('--page-size', type=int, default=20)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    for i, q in enumerate(a.queries):
        d = search(q, a.license, a.source, a.page_size)
        keep = [{k: x.get(k) for k in FIELDS} for x in d.get('results', [])]
        name = re.sub(r'[^a-z0-9]+', '-', q.lower()).strip('-') or 'query'
        with open(os.path.join(a.out, name + '.json'), 'w') as f:
            json.dump(keep, f, indent=1)
        print(f'{q}: {len(keep)} results')
        for x in keep:
            print(f"  {x['license']:>4} {(x['duration'] or 0) / 1000:6.1f}s  {x['title'][:50]}  ({x['creator']})  {x['url']}")
        if i < len(a.queries) - 1:
            time.sleep(20)

if __name__ == '__main__':
    main()
