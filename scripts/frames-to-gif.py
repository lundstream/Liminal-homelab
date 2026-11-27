#!/usr/bin/env python3
"""Item 45: a short moving picture for the README from frames the lab script captured.

    python scripts/frames-to-gif.py <frames dir> <out.gif> [--width 860] [--every 2] [--crop-height 760]

The frames are the job page captured every 2 s by `node scripts/lab.mjs patch ... --frames <dir>`
(or the gate with --frames). Every Nth frame is kept, the top of the page is cropped (the verdict,
the steps and the log), scaled down, and played at 0.5 s per frame with the last frame held.
Needs Pillow (a tool on the workstation, not a dependency of the app).
"""
import argparse
import pathlib
import sys

from PIL import Image


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument('frames')
    p.add_argument('out')
    p.add_argument('--width', type=int, default=860)
    p.add_argument('--every', type=int, default=2)
    p.add_argument('--crop-height', type=int, default=760)
    p.add_argument('--frame-ms', type=int, default=500)
    p.add_argument('--hold-ms', type=int, default=4000)
    a = p.parse_args()

    files = sorted(pathlib.Path(a.frames).glob('frame-*.jpg'))
    if not files:
        print(f'no frame-*.jpg in {a.frames}', file=sys.stderr)
        return 1
    keep = files[:: a.every]
    if keep[-1] != files[-1]:
        keep.append(files[-1])

    frames = []
    for f in keep:
        im = Image.open(f).convert('RGB')
        w, h = im.size
        im = im.crop((0, 0, w, min(h, a.crop_height)))
        nh = round(im.size[1] * a.width / w)
        im = im.resize((a.width, nh), Image.LANCZOS)
        frames.append(im)

    # One palette for every frame, so colours do not flicker from frame to frame.
    palette = frames[-1].quantize(colors=128, method=Image.Quantize.MEDIANCUT)
    out = [fr.quantize(palette=palette, dither=Image.Dither.NONE) for fr in frames]
    durations = [a.frame_ms] * (len(out) - 1) + [a.hold_ms]
    out[0].save(a.out, save_all=True, append_images=out[1:], duration=durations, loop=0, optimize=True, disposal=1)
    size = pathlib.Path(a.out).stat().st_size
    print(f'{len(out)} frames of {len(files)}, {a.width} px wide, {size / 1024:.0f} KiB: {a.out}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
