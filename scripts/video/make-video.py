"""Item 52: a video from the frames of one real recording (scripts/record-b.mjs), a workstation tool.

    python scripts/video/make-video.py <frames dir> <plan.json> <out.mp4>

The plan is a list of segments, each a stretch of the recording's own time (from, to, as the wall clock
showed it, Swedish time) played at a speed, with a caption. A frame is never changed: each real frame is
drawn unscaled above a band, and the band holds the caption, the time the frame was taken and how much faster
than real time it plays. Frames are only picked in order (the last frame taken at or before each moment of the
segment), never reordered, repeated out of order or taken from another run. ffmpeg (from Debian's archive, in a
local image `liminal-video-tool:local`, see docs/competition/video/README.md) encodes H.264, no sound.
"""
import bisect
import json
import math
import os
import shutil
import subprocess
import sys
from datetime import datetime, timedelta, timezone

from PIL import Image, ImageDraw, ImageFont

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
FONTS = os.path.join(REPO, 'web', 'public', 'fonts')
CET = timezone(timedelta(hours=1))  # Swedish time in November (no summer time)
BAND = 84
BG = (11, 16, 38)
FG = (236, 240, 250)
DIM = (160, 170, 200)
ACCENT = (240, 190, 90)


def parse(t):
    return datetime.fromisoformat(t.replace('Z', '+00:00'))


def local(hhmmss, day):
    """A wall-clock time of the recording's day, Swedish time, as an aware datetime."""
    h, m, s = (int(x) for x in hhmmss.split(':'))
    return datetime(day.year, day.month, day.day, h, m, s, tzinfo=CET)


def speed_text(speed):
    if abs(speed - 1) < 1e-9:
        return 'verklig hastighet'
    return f'{speed:g} gånger snabbare'.replace('.', ',')  # Swedish decimal comma


def main():
    frames_dir, plan_file, out = sys.argv[1], sys.argv[2], sys.argv[3]
    index = json.load(open(os.path.join(frames_dir, 'index.json'), encoding='utf8'))
    plan = json.load(open(plan_file, encoding='utf8'))
    # `--speed N --fps N`: every segment at one speed (the whole run, uncut, at a steady speed-up).
    opts = sys.argv[4:]
    if '--speed' in opts:
        for seg in plan['segments']:
            seg['speed'] = float(opts[opts.index('--speed') + 1])
    if '--fps' in opts:
        plan['fps'] = int(opts[opts.index('--fps') + 1])
    if '--crf' in opts:
        plan['crf'] = int(opts[opts.index('--crf') + 1])
    # The segments must follow each other without a gap: nothing of the recording is left out.
    for a, b in zip(plan['segments'], plan['segments'][1:]):
        if a['to'] != b['from']:
            raise SystemExit(f'a gap or an overlap between {a["to"]} and {b["from"]}')
    frames = [(parse(f['t']), f['f']) for f in index['frames']]
    frames.sort()
    times = [t for t, _ in frames]
    day = frames[0][0].astimezone(CET)
    fps = plan.get('fps', 10)
    w, h = index['width'], index['height']
    caption_font = ImageFont.truetype(os.path.join(FONTS, 'plex-sans-600.woff2'), 25)
    small_font = ImageFont.truetype(os.path.join(FONTS, 'plex-sans-400.woff2'), 18)
    clock_font = ImageFont.truetype(os.path.join(FONTS, 'plex-mono-400.woff2'), 30)

    probe = ImageDraw.Draw(Image.new('RGB', (10, 10)))
    for seg in plan['segments']:
        for key, font in (('caption', caption_font), ('sub', small_font)):
            if seg.get(key) and probe.textlength(seg[key], font=font) > w - 28 - 300:
                raise SystemExit(f'too long for one line: {seg[key]}')
        for text in (seg['caption'], seg.get('sub', '')):
            # A dash as punctuation (spaced hyphen, en or em dash); a hyphen inside a name (lab-linux) is a name.
            if ' - ' in text or '–' in text or '—' in text or text.startswith('-'):
                raise SystemExit(f'no dashes as punctuation in captions: {text}')

    work = out + '.frames'
    shutil.rmtree(work, ignore_errors=True)
    os.makedirs(work)
    n = 0
    cache = {}
    used = []
    for seg in plan['segments']:
        start, end = local(seg['from'], day), local(seg['to'], day)
        speed = seg['speed']
        count = max(1, math.ceil((end - start).total_seconds() / speed * fps))
        for k in range(count):
            at = start + timedelta(seconds=k * speed / fps)
            # The last frame taken at or before this moment (frames are in order; never one from later).
            i = bisect.bisect_right(times, at) - 1
            t, f = frames[max(0, i)]
            if f not in cache:
                cache.clear()
                cache[f] = Image.open(os.path.join(frames_dir, f)).convert('RGB')
            canvas = Image.new('RGB', (w, h + BAND), BG)
            canvas.paste(cache[f], (0, 0))
            d = ImageDraw.Draw(canvas)
            d.line([(0, h), (w, h)], fill=(40, 48, 80), width=2)
            d.text((28, h + 14), seg['caption'], font=caption_font, fill=FG)
            if seg.get('sub'):
                d.text((28, h + 50), seg['sub'], font=small_font, fill=DIM)
            clock = t.astimezone(CET).strftime('%H:%M:%S')
            cw = d.textlength(clock, font=clock_font)
            d.text((w - 28 - cw, h + 10), clock, font=clock_font, fill=ACCENT)
            st = speed_text(speed)
            sw = d.textlength(st, font=small_font)
            d.text((w - 28 - sw, h + 52), st, font=small_font, fill=DIM)
            n += 1
            canvas.save(os.path.join(work, f'o{n:05d}.png'), compress_level=1)
            used.append(f)
    print(f'{n} frames rendered at {fps} fps: {n / fps:.1f} s; {len(set(used))} distinct real frames used')

    crf = str(plan.get('crf', 26))
    cmd = ['docker', 'run', '--rm', '-v', f'{os.path.abspath(work)}:/in:ro', '-v', f'{os.path.dirname(os.path.abspath(out))}:/out',
           'liminal-video-tool:local', '-hide_banner', '-loglevel', 'error', '-y', '-framerate', str(fps), '-i', '/in/o%05d.png',
           '-c:v', 'libx264', '-preset', 'slow', '-tune', 'stillimage', '-crf', crf, '-pix_fmt', 'yuv420p',
           '-movflags', '+faststart', '-an', f'/out/{os.path.basename(out)}']
    subprocess.run(cmd, check=True, env={**os.environ, 'MSYS_NO_PATHCONV': '1'})
    shutil.rmtree(work, ignore_errors=True)
    size = os.path.getsize(out)
    print(f'{out}: {size / 1e6:.1f} MB')


if __name__ == '__main__':
    main()
