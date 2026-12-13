# Troubleshooting

## Setup

**`Python 3.11, 3.12 or 3.13 is required and none was found`**
Install one (`brew install python@3.12`, or use the installer from python.org), then re-run
`./setup.sh`. You can also point setup at a specific interpreter:
`MIRAGE_PYTHON=/path/to/python3.12 ./setup.sh`. If [`uv`](https://docs.astral.sh/uv/) is
installed and no suitable Python is found, setup uses uv to provision Python 3.12.

**`<OS> <arch> is untested`**
Setup has only been verified on macOS with Apple Silicon. Cactus publishes engines for
other platforms, so `MIRAGE_ALLOW_UNTESTED=1 ./setup.sh` lets you try. Please open an
issue with the result.

**Dependency installation fails**
Check your network connection, then delete `.venv/` and run `./setup.sh` again. The lock
file pins exact versions that have wheels for macOS arm64 on Python 3.12 and 3.13.

**Model download or checksum fails**
Setup downloads about 23 MB from `huggingface.co` (the Cactus-Compute organisation) at
pinned commits. A file is only used after its SHA-256 matches the pin shipped in
`cactus-compute`. Behind a proxy, set `HTTPS_PROXY`. Retrying is safe.

**Hugging Face prints "unauthenticated requests" warnings**
These are harmless. No token is needed; the model is public.

## Starting

**`port 8000 is already in use`**
MIRAGE PLAYGROUND may already be running: open http://localhost:8000. Otherwise use
another port with `MIRAGE_PORT=8001 ./start.sh`.

**The page opens but the header says verification failed**
Open http://localhost:8000/api/status and look at `model.checks`. Re-running
`./setup.sh` downloads and verifies the files again.

## Camera

**The browser does not ask for camera access, or shows no camera**
- Use `http://localhost:8000`, not a LAN IP address. Browsers only allow camera access on
  secure origins, and `localhost` counts as one.
- On macOS, open *System Settings → Privacy & Security → Camera* and allow your browser.
- Close other apps that hold the camera (video calls, OBS).
- If you have several cameras, pick one from the drop-down next to **Stop camera**.

**No camera at all?** Use **Upload** to run the model on a still image.

## Traffic Monitor

**The video does not load.** The browser decodes the file, so it must be a format the browser plays:
H.264 or VP9/AV1 in MP4, MOV or WebM is safe; HEVC (H.265) and old AVI codecs may not play in
Chrome. Convert with `ffmpeg -i in.mov -c:v libx264 -crf 20 -an out.mp4`.

**"FPS (ASSUMED)" in the header.** The browser could not measure the frame rate, so 30 fps is
assumed. Frame numbers and frame stepping may then be slightly off; timestamps are still exact.

**Counts look wrong.**
- Draw the line across one carriageway only (drag across the video after pressing **Draw** or `L`).
  A line that spans dividers, pavements or parked cars counts them when the camera moves.
- Set **Forward only** / **Reverse only** when all traffic on that carriageway goes one way.
- Use a fixed camera. A hand-held camera makes static objects appear to move across the line.
- Use **Accurate** mode. **Preview** skips frames, and a vehicle can cross between two analysed frames.
- Changing the line, the direction or the thresholds in *Settings* re-counts instantly from the
  stored detections; it never re-runs the model.

**Analysis is slow or memory grows.** Accurate mode stores each analysed frame (about 130 KB for 720p)
so results can be replayed on the exact frame. For long clips choose 10 or 5 fps, or a lower
*Input long side* in *Settings*. Clips longer than 60 s default to 10 fps, longer than 5 min to 5 fps.

## Performance

**Latency is higher than in the README**
- On battery, macOS may lower CPU clocks, and the fanless MacBook Air throttles during long
  sessions. Compare the first and last 10 s in `benchmarks/RESULTS.md`.
- Background work such as Spotlight indexing, backups or a browser with many tabs
  competes for the same CPU cores.
- The **Full** preset with polygon masks does the most work. Try **Balanced** or
  **Performance**, or lower the input resolution in *Settings → Capture*.
- The engine uses 4 threads by default, which suits the M4's 4 performance cores. On other
  chips try `MIRAGE_THREADS=0 ./start.sh` (engine default) or another value.

**Inference FPS is lower than camera FPS**
That is expected. The camera delivers about 30 fps; the model processes the newest frame
whenever it finishes the previous one and skips the rest (shown as *Dropped*). See
"Model, end-to-end and camera FPS" in the README.

## Tests and benchmarks

```sh
./.venv/bin/python -m pytest -q             # backend tests (integration tests need ./setup.sh)
node --test tests/*.mjs                     # frontend tests: hit-testing + traffic logic (Node 18+)
./.venv/bin/python scripts/traffic_check.py --video clip.mp4 --url http://localhost:8000   # Traffic Monitor end-to-end
./scripts/fetch_samples.sh                  # COCO benchmark photos (downloaded, not committed)
./.venv/bin/python scripts/benchmark.py     # writes benchmarks/results.json + RESULTS.md
```

Run the benchmark with the server stopped, on AC power, with other apps closed.

## Uninstall

Delete the project folder. The official Cactus downloader also keeps copies of what it
downloaded in shared caches, which you can delete as well:

- `~/.cache/cactus/` (engine and weights, about 23 MB)
- the Mirage and Cactus entries under `~/.cache/huggingface/hub/`
- pip's download cache
