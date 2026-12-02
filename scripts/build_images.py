#!/usr/bin/env python3
"""Step 3: Extract Theory raster images, resize (max width 800px), and save as WebP."""

import glob
import io
import json
import os
import pymupdf
from PIL import Image


def main():
    pdf_path = glob.glob("*.pdf")[0]
    doc = pymupdf.open(pdf_path)

    out_dir = "assets/images"
    os.makedirs(out_dir, exist_ok=True)

    seen_xrefs = {}  # xref -> webp_rel_path
    page_manifest = {}  # str(page_num) -> list of dicts
    total_bytes = 0
    skipped_small = 0

    # Theory pages: p.9 ~ p.449 (0-based 8..449)
    for pno in range(8, 449):
        page_num = pno + 1
        page = doc[pno]
        imgs = page.get_images(full=True)
        if not imgs:
            continue

        page_list = []
        for idx, img in enumerate(imgs, start=1):
            xref = img[0]
            if xref in seen_xrefs:
                rel_path, w, h = seen_xrefs[xref]
                page_list.append({"path": rel_path, "width": w, "height": h, "xref": xref})
                continue

            base = doc.extract_image(xref)
            if not base:
                continue
            w, h = base["width"], base["height"]
            if w < 50 or h < 50:
                skipped_small += 1
                continue

            pil_img = Image.open(io.BytesIO(base["image"]))
            if pil_img.mode not in ("RGB", "RGBA"):
                pil_img = pil_img.convert("RGB")

            if pil_img.width > 800:
                ratio = 800.0 / pil_img.width
                new_h = max(1, int(round(pil_img.height * ratio)))
                pil_img = pil_img.resize((800, new_h), Image.Resampling.LANCZOS)

            fname = f"p{page_num:03d}_{idx:02d}.webp"
            rel_path = f"assets/images/{fname}"
            pil_img.save(rel_path, format="WEBP", quality=80, method=6)

            fsize = os.path.getsize(rel_path)
            total_bytes += fsize
            seen_xrefs[xref] = (rel_path, pil_img.width, pil_img.height)
            page_list.append({
                "path": rel_path,
                "width": pil_img.width,
                "height": pil_img.height,
                "xref": xref,
            })

        if page_list:
            page_manifest[str(page_num)] = page_list

    os.makedirs("data", exist_ok=True)
    manifest_path = "data/image_manifest.json"
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(page_manifest, f, ensure_ascii=False, indent=2)

    print(
        f"Extracted {len(seen_xrefs)} unique WebP images ({total_bytes / (1024*1024):.2f} MB) "
        f"across {len(page_manifest)} pages (skipped small: {skipped_small})"
    )


if __name__ == "__main__":
    main()
