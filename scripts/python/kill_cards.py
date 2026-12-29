"""Finds Warzone kill cards ("5TH KILL") and medals ("TRIPLE KILL") at every keyframe.

Both show bottom center and only for the player's own kills. The card label is white text on a red strip and
the medal is cyan text, so colour finds them and tesseract only reads the few frames that match.

usage: kill_cards.py <src> <outDir> <startTime> <deadlineEpochSec> <start-end> [<start-end> ...]
Writes <outDir>/<chunkStart>.json per 10 minute chunk: [{t, reads?: [text], medal?}].
Prints "done" or "partial". Safe to run again: finished chunks are kept.
"""
import difflib
import json
import os
import re
import subprocess
import sys
import tempfile
import time

import numpy as np
from PIL import Image

CHUNK = 600
CHUNK_COST = 25  # seconds one chunk can take
X, Y, W, H = 510, 490, 260, 130  # crop of a 1280x720 frame
MEDALS = ["DOUBLE KILL", "TRIPLE KILL", "QUAD KILL", "BLOODTHIRSTY", "MERCILESS", "RUTHLESS", "RELENTLESS", "BRUTAL", "GROUNDED"]


def ocr(gray, extra=()):
    """gray is dark text on light. Upscaled, padded, read as one line."""
    im = Image.fromarray(gray.astype(np.uint8))
    im = im.resize((im.width * 6, im.height * 6), Image.BICUBIC)
    pad = Image.new("L", (im.width + 80, im.height + 80), 255)
    pad.paste(im, (40, 40))
    fd, p = tempfile.mkstemp(suffix=".png")
    os.close(fd)
    try:
        pad.save(p)
        r = subprocess.run(["tesseract", p, "-", "--psm", "7", *extra], capture_output=True, text=True, env={**os.environ, "OMP_THREAD_LIMIT": "1"})
        return " ".join(r.stdout.upper().split())
    finally:
        os.remove(p)


def stretch(x, lo, hi):
    a, b = np.percentile(x, lo), np.percentile(x, hi)
    return 255 - np.clip((x - a) / max(b - a, 1) * 255, 0, 255)


def card_reads(f):
    """OCR reads of the red "nTH KILL" strip, or None when there is no strip. warzone-cards.ts turns the reads into numbers."""
    lab = f[104:118, 98:162].astype(int)
    r, g, b = lab[..., 0], lab[..., 1], lab[..., 2]
    red = (r - g > 45) & (r - b > 25) & (g < 110)
    white = (r > 170) & (g > 150) & (b > 150)
    if red.mean() <= 0.35 or white.mean() <= 0.04:
        return None
    # White text is high in green and blue, the red strip is not.
    x = np.minimum(f[104:118, 98:163, 1].astype(int), f[104:118, 98:163, 2].astype(int))
    row = x - np.median(x, axis=1, keepdims=True)
    args = ["-c", "tessedit_char_whitelist=0123456789STNDRHKIL "]
    reads = [ocr(stretch(x, 50, 99.5), args), ocr(stretch(row, 50, 99.5), args), ocr(stretch(x, 30, 99), args)]
    # A real card reads as letters of "nTH KILL". Red scenery reads as nothing or a stray character.
    return reads if any(len(re.findall(r"[STNDRHKIL]", t)) >= 3 or re.search(r"\d(ST|ND|RD|TH)", t) for t in reads) else None


def medal(f):
    c = f[6:28, 55:205].astype(int)
    r, g, b = c[..., 0], c[..., 1], c[..., 2]
    cy = (g > 170) & (b > 150) & (g - r > 45) & (g - b < 60) & (g - b > -5)
    if not 0.05 < cy.mean() < 0.32 or np.abs(np.diff(cy[8:16].astype(int), axis=1)).sum() / 8 <= 10:
        return None
    a = f[6:27, 50:215].astype(int)
    lum = np.minimum(a[..., 1], a[..., 2])
    best = (0.0, None)
    for im in (stretch(np.clip(lum - a[..., 0] // 2, 0, 255), 60, 99.5), 255 - 255 * ((lum > 150) & (a[..., 1] - a[..., 0] > 30))):
        txt = re.sub(r"[^A-Z ]", "", ocr(im)).strip()
        for name in MEDALS:
            for i in range(max(1, len(txt) - len(name) + 1)):
                s = difflib.SequenceMatcher(None, txt[i : i + len(name)], name).ratio()
                if s > best[0]:
                    best = (s, name)
    return best[1] if best[0] >= 0.65 else None


def chunk(src, dst, start, length, start_time):
    with tempfile.TemporaryFile() as err:
        p = subprocess.Popen(
            ["ffmpeg", "-hide_banner", "-v", "info", "-skip_frame", "nokey", "-ss", str(start), "-t", str(length + 1), "-copyts", "-i", src, "-an",
             "-vf", f"showinfo,scale=1280:720,crop={W}:{H}:{X}:{Y}", "-vsync", "0", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"],
            stdout=subprocess.PIPE, stderr=err)
        raw = p.stdout.read()
        if p.wait() != 0:
            raise RuntimeError(f"kill_cards: ffmpeg failed at {start}")
        err.seek(0)
        times = [float(x) - start_time for x in re.findall(r"Parsed_showinfo.*?\bpts_time:\s*([\d.]+)", err.read().decode("utf8", "replace"))]
    n = len(raw) // (W * H * 3)
    frames = np.frombuffer(raw[: n * W * H * 3], np.uint8).reshape(n, H, W, 3)
    found = []
    for t, f in zip(times, frames):
        if t < start - 1 or t >= start + length:
            continue
        reads, med = card_reads(f), medal(f)
        if reads or med:
            found.append({"t": round(t, 3), **({"reads": reads} if reads else {}), **({"medal": med} if med else {})})
    with open(dst + ".tmp", "w") as fh:
        json.dump(found, fh)
    os.rename(dst + ".tmp", dst)


def main():
    src, out, start_time, deadline = sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4])
    os.makedirs(out, exist_ok=True)
    for r in sys.argv[5:]:
        a, b = map(float, r.split("-"))
        c = a
        while c < b:
            length = min(CHUNK, b - c)
            # The end is part of the name, so a match whose end moved is read again.
            dst = os.path.join(out, f"{round(c)}-{round(c + length)}.json")
            if not os.path.exists(dst):
                if time.time() + CHUNK_COST > deadline:
                    print("partial")
                    return
                chunk(src, dst, c, length, start_time)
            c += CHUNK
    print("done")


main()
