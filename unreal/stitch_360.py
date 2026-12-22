"""Join the six faces of each view into a 2:1 360° JPEG and write views-360.json for the viewer.

Usage: python -I stitch_360.py <views.json> <faces folder> <output folder> [width]     (needs numpy and Pillow)
"""
import json
import os
import sys
import numpy as np
from PIL import Image

FOV = 100.0


def rot(yaw, pitch):
    """Camera axes (forward, right, up) with x forward, y right, z up."""
    cy, sy, cp, sp = np.cos(yaw), np.sin(yaw), np.cos(pitch), np.sin(pitch)
    return np.array([cy * cp, sy * cp, sp]), np.array([-sy, cy, 0.0]), np.array([-cy * sp, -sy * sp, cp])


def sample(img, x, y):
    h, w = img.shape[:2]
    x, y = np.clip(x, 0, w - 1.001), np.clip(y, 0, h - 1.001)
    x0, y0 = x.astype(int), y.astype(int)
    fx, fy = (x - x0)[:, None], (y - y0)[:, None]
    return (img[y0, x0] * (1 - fx) + img[y0, x0 + 1] * fx) * (1 - fy) + (img[y0 + 1, x0] * (1 - fx) + img[y0 + 1, x0 + 1] * fx) * fy


def stitch(faces, width):
    height, t = width // 2, np.tan(np.radians(FOV / 2))
    out = np.zeros((height, width, 3), np.uint8)
    lon = (np.arange(width) + 0.5) / width * 2 * np.pi - np.pi  # 0 = middle of the image = heading
    for r0 in range(0, height, 256):
        lat = np.pi / 2 - (np.arange(r0, min(height, r0 + 256)) + 0.5) / height * np.pi
        lo, la = np.meshgrid(lon, lat)
        d = np.stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)], -1).reshape(-1, 3)
        acc, wt = np.zeros((len(d), 3)), np.zeros(len(d))
        for img, yaw, pitch in faces:
            f, r, u = rot(np.radians(yaw), np.radians(pitch))
            z = d @ f
            ok = z > 1e-3
            a, b = np.full(len(d), 9.0), np.full(len(d), 9.0)
            a[ok], b[ok] = (d[ok] @ r) / z[ok], (d[ok] @ u) / z[ok]
            m = np.maximum(np.abs(a), np.abs(b))
            w = np.clip((t * 0.995 - m) / (t * 0.995 - 1 / (t * 0.995)), 0, 1)  # fades across the overlap
            k = np.nonzero(w > 0)[0]
            n = img.shape[0]
            acc[k] += sample(img, (a[k] / t + 1) / 2 * n - 0.5, (1 - b[k] / t) / 2 * n - 0.5) * w[k, None]
            wt[k] += w[k]
        out[r0:r0 + len(lat)] = np.clip(acc / wt[:, None] + 0.5, 0, 255).astype(np.uint8).reshape(len(lat), width, 3)
    return Image.fromarray(out)


def main():
    views, src, dst = sys.argv[1:4]
    width = int(sys.argv[4]) if len(sys.argv) > 4 else 6144
    os.makedirs(dst, exist_ok=True)
    panos = []
    for v in json.load(open(views, encoding='utf-8'))['views']:
        base = os.path.splitext(v['file'])[0]
        files = [(os.path.join(src, f'{base}_{k}.png'), y, p) for k, y, p in (('f', 0, 0), ('r', 90, 0), ('b', 180, 0), ('l', 270, 0), ('u', 0, 90), ('d', 0, -90))]
        if not all(os.path.exists(f[0]) for f in files):
            print('skipped (faces missing):', v['name'])
            continue
        stitch([(np.asarray(Image.open(f).convert('RGB'), np.float64), y, p) for f, y, p in files], width).save(os.path.join(dst, v['file']), quality=90, optimize=True)
        panos.append({k: v[k] for k in ('file', 'name', 'E', 'N', 'Z', 'heading')})
        print('wrote', v['file'])
    with open(os.path.join(dst, 'views-360.json'), 'w', encoding='utf-8') as f:
        json.dump({'format': 'corridor-viewer-360', 'panos': panos}, f, indent=1)


main()
