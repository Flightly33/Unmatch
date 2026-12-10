#!/usr/bin/env python3
"""Rebuild public/sfx/ from the CC0 recordings listed in sources.json.

    python3 scripts/sfx/make_sfx.py            # writes public/sfx/*.mp3
    python3 scripts/sfx/make_sfx.py --out /tmp/sfx

Needs ffmpeg (with libmp3lame) and numpy. Downloads the source previews into a fresh
temporary folder, then for each one-shot finds the impact inside its search window, trims
from just before the transient to where it has decayed by 40 dB, high-passes at 50 Hz,
fades the edges and normalizes to -1 dBFS. The crowd loop is cut from a steady stretch,
has claps and distant kicks tamed so nothing stands out on every repeat, and is normalized
to an RMS of -20 dBFS; the game crossfades its last second into its first to loop it.
"""
import argparse, json, os, shutil, subprocess, tempfile, urllib.request
import numpy as np

SR = 44100
HERE = os.path.dirname(os.path.abspath(__file__))

def load(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).astype(np.float64)

def highpass(x, fc=50.0):
    a = np.exp(-2 * np.pi * fc / SR)
    def run(v):
        y = np.empty_like(v); py = px = 0.0
        for n in range(len(v)):
            py = a * (py + v[n] - px); px = v[n]; y[n] = py
        return y
    return run(run(x)[::-1])[::-1]  # forward + backward: no phase shift

def env(x, win):
    return np.sqrt(np.convolve(x * x, np.ones(win) / win, mode='same')) + 1e-12

def encode(x, path, kbps):
    pcm = np.clip(x, -1, 1).astype(np.float32).tobytes()
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '1', '-i', '-',
                    '-c:a', 'libmp3lame', '-b:a', f'{kbps}k', path], input=pcm, check=True)

def oneshot(x, spec):
    a = int(spec['search_start'] * SR); b = int((spec['search_start'] + spec['search_length']) * SR)
    pk = a + int(np.abs(x[a:b]).argmax()); peak = abs(x[pk])
    e1 = env(x, 44)
    s = pk
    while s > 0 and e1[s] > peak * 10 ** (-36 / 20): s -= 1
    s = max(0, s - int(0.002 * SR))
    e10 = env(x, 441)
    end = min(len(x), s + int(spec['max_length'] * SR))
    q = pk
    while q < end and e10[q] > peak * 10 ** (-40 / 20): q += 1
    end = min(end, q + int(0.02 * SR))
    seg = x[s:end].copy(); n = len(seg)
    fi = int(0.0015 * SR); seg[:fi] *= np.linspace(0, 1, fi)
    fo = min(int(0.06 * SR), n // 4); seg[n - fo:] *= np.cos(np.linspace(0, np.pi / 2, fo)) ** 2
    return seg * 10 ** (-1 / 20) / np.abs(seg).max()

def crowd(x, spec):
    x = x[int(spec['start'] * SR):int((spec['start'] + spec['length']) * SR)].copy()
    hop = int(0.005 * SR); nf = len(x) // hop
    e = 20 * np.log10(np.sqrt((x[:nf * hop].reshape(nf, hop) ** 2).mean(1)) + 1e-9)
    bg = np.array([np.median(e[max(0, i - 40):i + 40]) for i in range(nf)])
    red = np.minimum(0, (bg + 6) - e)
    red = np.minimum.reduce([np.roll(red, k) for k in range(-3, 4)])
    k = np.hanning(9); k /= k.sum(); red = np.convolve(red, k, mode='same')
    g = np.repeat(10 ** (red / 20), hop); g = np.concatenate([g, np.full(len(x) - len(g), g[-1])])
    x = x * g
    fi = int(0.01 * SR); x[:fi] *= np.linspace(0, 1, fi); x[-fi:] *= np.linspace(1, 0, fi)
    x *= 10 ** (spec['rms_dbfs'] / 20) / np.sqrt((x * x).mean())
    return x

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--out', default=os.path.join(HERE, '..', '..', 'public', 'sfx'))
    a = ap.parse_args()
    cfg = json.load(open(os.path.join(HERE, 'sources.json')))
    os.makedirs(a.out, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix='sfx-src-')
    try:
        audio = {}
        for sid, src in cfg['sources'].items():
            path = os.path.join(tmp, sid + '.mp3')
            req = urllib.request.Request(src['file_url'], headers={'User-Agent': 'unmatch-sfx-build/1.0'})
            with urllib.request.urlopen(req, timeout=60) as r, open(path, 'wb') as f:
                f.write(r.read())
            audio[sid] = highpass(load(path))
        for spec in cfg['oneshots']:
            encode(oneshot(audio[spec['source']], spec), os.path.join(a.out, spec['file']), 96)
            print('wrote', spec['file'])
        for spec in cfg['loops']:
            encode(crowd(audio[spec['source']], spec), os.path.join(a.out, spec['file']), spec['kbps'])
            print('wrote', spec['file'])
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

if __name__ == '__main__':
    main()
