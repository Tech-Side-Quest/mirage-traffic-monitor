#!/usr/bin/env bash
# Download the three COCO val2017 photos used by scripts/benchmark.py and the
# recorded raw outputs in samples/. They are fetched from the official COCO
# image server instead of being redistributed here: COCO images come from
# Flickr under their photographers' individual licences (see cocodataset.org).
set -euo pipefail
cd "$(dirname "$0")/../samples"
fetch() {
  if [[ -f "$2" ]]; then echo "[samples] $2 present"; return; fi
  echo "[samples] downloading $2"
  curl -fsSL --retry 3 -o "$2.part" "http://images.cocodataset.org/val2017/$1" && mv "$2.part" "$2"
}
fetch 000000000139.jpg coco_street.jpg
fetch 000000039769.jpg coco_cats.jpg
fetch 000000000724.jpg coco_stopsign.jpg
echo "[samples] done"
