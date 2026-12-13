<div align="center">

# MIRAGE TRAFFIC MONITOR

**Tech Side Quest · Experiment 002**

Count vehicles in your own traffic video with a 22 MB vision model running on your laptop's CPU.<br>
Detection, class colours, tracking, line counting and analytics. Nothing leaves your machine.

[Quick start](#quick-start) · [How to use it](#how-to-use-it) · [How it works](#how-it-works) · [Measured results](#measured-results) · [Limitations](#limitations) · [Technical notes](docs/traffic-monitor/TECHNICAL_NOTES.md) · [Troubleshooting](docs/TROUBLESHOOTING.md)

</div>

> [!NOTE]
> This is an independent community project. It is **not** an official Cactus Compute product. The Mirage model and the Cactus engine are made by [Cactus Compute](https://cactuscompute.com).

> [!IMPORTANT]
> **Counting accuracy has not been validated** against a manual ground-truth count. The app shows what Mirage and the tracker produced. Use the built-in **08 / Validation** panel with your own manual count before you trust the numbers on your footage.

## Overview

The Traffic Monitor turns Cactus Compute's [Mirage](https://huggingface.co/Cactus-Compute/mirage) vision model into a vehicle counter. You load a video, Mirage looks at its frames one by one, and the app does the following:
1. sorts Mirage's labels into vehicle classes;
2. links the boxes into tracks;
3. counts each tracked vehicle once when it crosses a line you draw.

It is built on [**MIRAGE PLAYGROUND**](https://github.com/Tech-Side-Quest/mirage-playground) (Experiment 001) and uses the same local backend, model and neo-brutalist design system. That project's live-camera **Explorer** is included here unchanged, at `/`. The Traffic Monitor is at `/traffic`.

| Layer | What it is | Who makes it | In this repo? |
|---|---|---|---|
| **Traffic Monitor + Explorer** | Browser app and a small local FastAPI server | this project (MIT) | ✅ |
| **Cactus engine** | Native inference runtime (`libcactus`) and the `cactus-compute` Python SDK | Cactus Compute (Apache-2.0) | ❌ installed by `./setup.sh` |
| **Mirage** | The 51.3M-parameter, 21.6 MB vision model (`mirage.cact`) | Cactus Compute (Apache-2.0) | ❌ downloaded by `./setup.sh` |

## Features

- **Your video stays in the browser tab.** The file is opened with an object URL and is never uploaded. Only single JPEG frames go to Mirage on `127.0.0.1`.
- **Accurate mode** analyses every frame, or 15, 10 or 5 frames per second, in order, and waits for each result, so no frame is skipped. **Preview mode** plays in real time and analyses the newest frame whenever Mirage is free. It counts the frames it skips and shows them.
- **Vehicle classes.** An explicit synonym table maps Mirage's free-text labels to car, motorcycle, bus, truck, auto-rickshaw, bicycle or other. Each class has its own colour. Labels that are not vehicles are dropped, and *Settings* lists every label Mirage returned and where it went.
- **Tracking without a second neural network.** A simplified SORT-style tracker uses IoU, constant-velocity prediction and a size gate. A track is confirmed after 3 hits, and duplicate boxes are merged.
- **Line counting.** Drag a line across the road. A confirmed track counts once when it crosses the drawn segment. A ±12 px hysteresis band stops jitter from causing counts, and a crossing that repeats within 1 s is suppressed. You can count both directions, forward only or reverse only.
- **Six demo stages** (`0`–`5`): raw video → detection → class colours → tracking → counting → full analytics. Results are stored per frame, so changing the stage, the line or a threshold re-counts instantly without running the model again. Replays never double-count.
- **Analytics:**
  - counts per class and direction, vehicles per minute, flow over time, cumulative count and a crossing-event log;
  - tracking-quality signals: short-lived tracks, *possible* ID switches and merged duplicates;
  - Mirage vs app timings.
- **CSV and JSON export.** A **validation panel** compares the counts with your manual count and reports missed and extra vehicles, error %, precision and recall.
- **Presentation stage** for screen recording, at 16:9 and at 9:16 with an Instagram safe-area guide, plus annotated screenshots and WebM recording.

Speed and density are not shown on purpose: both need a camera calibration (metres per pixel, road area) that an ordinary clip does not have.

## Quick start

```sh
git clone https://github.com/Tech-Side-Quest/mirage-traffic-monitor.git
cd mirage-traffic-monitor
./setup.sh      # one time: isolated .venv, pinned deps, official model download + checksum, smoke test
./start.sh      # opens http://localhost:8000
```

Then open **http://localhost:8000/traffic**, or click **Traffic** in the header.

What `./setup.sh` does:
1. Checks the platform (macOS on Apple Silicon is the tested configuration).
2. Finds Python 3.11–3.13, or uses `MIRAGE_PYTHON=/path/to/python`, or `uv` if installed, and creates an isolated `./.venv`. Nothing is installed globally.
3. Installs exact pinned versions from `requirements.lock.txt`.
4. Downloads `mirage.cact` (21.6 MB) and the Cactus engine (1.6 MB) from Cactus Compute's Hugging Face repositories at pinned commits (the Mirage revision is set in `scripts/fetch_model.py`), checks their SHA-256 against the pins in `cactus-compute`, and stores them in `./models`.
5. Runs an offline smoke test on a bundled CC0 photo.

After setup, the app works offline. Options: `MIRAGE_PORT=8001 ./start.sh` · `MIRAGE_THREADS=0 ./start.sh` (the engine chooses the thread count) · `./start.sh --no-browser`

### System requirements

| | Tested | Notes |
|---|---|---|
| Hardware | **MacBook Air, Apple M4 (4P + 6E cores), 16 GB** | Other Apple Silicon Macs should work but are untested |
| OS | **macOS 27.2** | |
| Python | **3.12 and 3.13** (setup accepts 3.11, untested) | Homebrew, python.org or uv. Conda is not needed. |
| Browser | **Google Chrome** | Frame-accurate seeking uses `requestVideoFrameCallback`. Safari and Firefox are untested |
| Disk | about 160 MB | `.venv` (about 135 MB) plus 23 MB of model files. Accurate mode also keeps the analysed frames in browser memory: about 130 KB per 720p frame |
| Network | Only during `./setup.sh` | |
| Node.js | 18+, only for the frontend tests | |

**Windows, Linux and Intel Macs are untested.** Setup stops on them unless you opt in with `MIRAGE_ALLOW_UNTESTED=1 ./setup.sh`.

## How to use it

1. **Use your own video.** Film from a fixed position, such as a tripod or a balcony rail, with the road crossing the frame. Keep the file outside this repository or in `traffic-videos/`, which is git-ignored. Formats: H.264, VP9 or AV1 in MP4, MOV or WebM. Chrome may not play HEVC; see [Troubleshooting](docs/TROUBLESHOOTING.md#traffic-monitor).
2. Click **Upload video**, choose **Accurate · Every frame** (or 15/10/5 fps for long clips), then click **Analyse** and wait for 100%.
3. Press **Draw** (or `L`) and drag a line across **one** carriageway. Set **Direction** to match the traffic. **Swap** flips which side is forward.
4. Step through the stages with `0`–`5`. Watch the counts in stage 04 and the analytics in stage 05.
5. Optional: enter a manual count in **08 / Validation**, or mark each crossing with **+ Fwd / + Rev** while stepping through. This is the only way to call your result validated.
6. Click **CSV** (crossing events) or **JSON** (full report). Exports are named `mirage-traffic-*` and are git-ignored.

Keyboard: `Space` play/pause · `←` `→` step a frame · `Home` start · `0`–`5` stage · `L` draw line · `P` present · `F` fullscreen (in presentation) · `S` shot (PNG) · `R` record (WebM) · `Esc` cancel / unpin / exit

Avoid publishing footage where licence plates or faces are readable.

## How it works

```mermaid
flowchart LR
    subgraph Browser["Browser tab · frontend/js/traffic/ (vanilla ES modules, no build step)"]
        V["Your video<br/>object URL, never uploaded"] --> G["Frame-accurate seek<br/>JPEG encode"]
        S[("Stored samples<br/>JPEG + Mirage objects + timings")]
        P["parseDetections → filterVehicles<br/>→ Tracker → LineCounter → analytics"]
        UI["Canvas · panels · charts<br/>CSV / JSON export"]
    end
    subgraph Server["Local server · backend/ (FastAPI on 127.0.0.1:8000)"]
        WS["/ws WebSocket"] --> M["Mirage.describe()<br/>objects: bbox, score, mask"]
    end
    G -- "JPEG frame k" --> WS
    M -- "objects for frame k" --> S
    S --> P --> UI
```

- **Detecting is not counting.** On the test clip Mirage returned a median of 27 vehicle boxes per frame, which is over 12,000 boxes across 462 frames. The dashboard keeps three numbers apart:
  - **Visible:** boxes in the current frame;
  - **Active / Unique tracks:** the same vehicle followed across frames;
  - **Crossings:** confirmed tracks that crossed the line, counted once each.
- **Results are drawn only on their own frame.** The viewport shows the stored JPEG of the analysed frame with that frame's boxes. Past the analysed range it shows **NOT ANALYSED** instead of reusing old predictions.
- **Everything after Mirage is deterministic.** Tracks, crossings and every number on screen are re-derived from the stored samples (`TrafficAnalysis` in `analysis.js`). The same input always gives the same counts.
- **Counting geometry.** The counter uses the 2-D cross product of the line and the bottom-centre of each box (where the vehicle meets the road). A vehicle counts when its side changes and its path cuts the drawn segment.

[docs/traffic-monitor/TECHNICAL_NOTES.md](docs/traffic-monitor/TECHNICAL_NOTES.md) has the full design: why this tracker instead of centroid, Hungarian, Kalman or ByteTrack, the counting safeguards, the analytics definitions, and a real ID-switch bug found in testing and how it was fixed.

## Measured results

These come from **one 15.4 s clip** (720×1280, 29.93 fps, 462 frames). It shows dense city traffic and was filmed hand-held. It is a third-party clip, so it is **not** included and no screenshots of it are published. Conditions: Apple M4, 16 GB, macOS 27.2, AC power, Mirage on the CPU (ARM64 NEON, 4 threads), headless Chrome driven by `scripts/traffic_check.py`. **Background load was present**, so expect equal or better numbers on an idle machine.

| Metric (Accurate mode, every frame) | Result |
|---|---|
| Frames analysed | 462 / 462, none skipped |
| Mirage model time, avg / p95 | 163.5 / 249.5 ms (median 162.4, min 97.8) |
| End-to-end per frame (seek → result → tracking) | 206.3 ms avg; Mirage is about 80% of it |
| Tracking + counting time | 0.1–0.3 ms per frame |
| Processed rate | 4.85 frames/s: 95.3 s of wall time for 15.4 s of video |
| Backend memory / CPU | 144 MB RSS / about 2.8 cores |

The counts on that clip are measured application outputs and **are not validated**:
- **Default line, both directions:** 37 crossings.
- **Line across the near carriageway:** 31 crossings.

Two accurate runs gave identical results. An AI-assisted visual spot-check of the 31 near-carriageway events found:
- 20 real vehicles crossing in the right direction;
- 7 wrong counts: two static roadside objects that "moved" with the camera, and five reverse counts on a one-way road;
- 4 unclear events.

The spot-check cannot measure missed vehicles, so it is not a validation. Full tables: [technical notes, section 2](docs/traffic-monitor/TECHNICAL_NOTES.md#2-measured-results).

**About the "34 crossings" in the video.** The Experiment 002 video narrates 34 crossings (33 cars, 1 bus). That figure is not from the runs above, and it does not appear on any dashboard frame of the video's screen recording. The recording shows the same clip counted with other hand-drawn lines, which give other counts: for example 28 at the end of the clip. The exact settings behind 34 could not be recovered, and the discrepancy has **not been reconciled**. See [Figures in the Tech Side Quest video](docs/traffic-monitor/TECHNICAL_NOTES.md#figures-in-the-tech-side-quest-video-not-reconciled).

## Limitations

- **Accuracy is not validated.** No precision, recall or per-class error figure has been measured against ground truth.
- **Mirage's labels limit the classes.**
  - On the test clip, Mirage labelled auto-rickshaws as `car`.
  - It labelled most two-wheeler riders as `pedestrian` or `person`, so most two-wheelers were **not counted**.
  - Every counted vehicle on that clip came out as Car, so the per-class split was not meaningful there.
  - The categories are never forced: a class count stays at 0 unless Mirage names that class.
- **Fragmented tracks.** Mirage's boxes for one vehicle change size and drop out between frames. On the test clip, 457 tracks were confirmed for far fewer real vehicles. This is the main source of error.
- **A moving camera creates false counts.** A hand-held camera makes static objects appear to cross the line. Use a fixed camera; this was not tested.
- **Preview mode skips frames.** A vehicle can cross between two analysed frames. Use Accurate mode for counting.
- **Speed.** About 5 analysed frames per second on an M4 CPU, so analysing every frame of a 1-minute 30 fps clip takes about 6 minutes. Clips longer than 60 s default to 10 fps, and clips longer than 5 minutes to 5 fps.
- **Memory.** Accurate mode keeps each analysed frame in the tab, about 130 KB for 720p.
- **"Possible ID switches" is a heuristic.** A true rate needs annotated tracks.
- **One video at a time,** and the server is meant for your own machine. Don't expose it on a network.

The Explorer's own limitations (misclassification, OCR errors, uncalibrated scores) are listed in the [MIRAGE PLAYGROUND README](https://github.com/Tech-Side-Quest/mirage-playground#limitations).

## Privacy and security

- Inference runs locally. After setup the server makes no network requests: telemetry is off and Hugging Face is forced offline.
- The server binds to `127.0.0.1`. It rejects requests addressed to any other host name (DNS-rebinding protection) and WebSocket connections opened by other websites.
- Nothing is written to disk unless you click **Shot**, **Rec**, **CSV** or **JSON**.
- The project needs no API keys or secrets. `.env` files are git-ignored anyway.
- Videos, recordings and exports are git-ignored: `*.mp4 *.mov *.m4v *.mkv *.avi *.webm`, `traffic-videos/`, `traffic-shots/`, `mirage-traffic-*`.

## Tests

```sh
./.venv/bin/python -m pytest -q            # 18 backend tests (2 need the model from ./setup.sh)
node --test tests/*.mjs                    # 29 frontend tests: 20 traffic (synthetic detections) + 9 Explorer hit-testing
./.venv/bin/python scripts/traffic_check.py --video /path/to/your-clip.mp4 --url http://localhost:8000   # end-to-end, headless Chrome, your video
```

## Project structure

```
mirage-traffic-monitor/
├── setup.sh · start.sh      one-time install · launch the server + open the browser
├── backend/                 FastAPI app (/ws, /api/describe, /api/status, /traffic), Mirage wrapper, model verification
├── frontend/
│   ├── traffic.html         Traffic Monitor (Experiment 002)
│   ├── index.html           Explorer (Experiment 001, unchanged)
│   ├── css/                 app.css · traffic.css
│   └── js/traffic/          config · vehicles · geometry · tracker · counter · analytics
│                            analysis · video · runner · render · charts · export · app
├── design-system/           tokens · typography · components · layout · fonts/ (OFL)
├── scripts/                 fetch_model · smoke_test · benchmark · traffic_check · ui checks
├── tests/                   pytest (backend) + node:test (traffic logic, hit-testing)
├── samples/                 CC0 demo photos and recorded model JSON (Explorer)
├── benchmarks/              Explorer model-latency results from the test machine
├── docs/                    TROUBLESHOOTING.md · traffic-monitor/TECHNICAL_NOTES.md · assets/
└── models/                  filled by setup.sh, never committed
```

## Credits

- **[Cactus Compute](https://cactuscompute.com)** for the Mirage model, the Cactus engine and the `cactus-compute` SDK (Apache-2.0). This project builds an application around their work.
- The tracker design follows the ideas of **SORT** (Bewley et al., 2016, "Simple Online and Realtime Tracking"). It is a simplified re-implementation, not their code.
- Fonts: [Space Grotesk](https://github.com/floriankarsten/space-grotesk), [IBM Plex Mono](https://github.com/IBM/plex) and [Inter](https://github.com/rsms/inter), all under SIL OFL 1.1.
- Explorer demo photos: Lauren Mancke and Peter Miranda (CC0, via Unsplash / Wikimedia Commons).

Full details: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

The original code in this repository is released under the [MIT License](LICENSE). That licence does not extend to the Mirage weights, the Cactus engine or SDK, the fonts or the demo photos. Each keeps its own licence, as listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The model weights and engine are not redistributed here: `./setup.sh` downloads them from Cactus Compute's official repositories.

## Tech Side Quest

**Small models. Massive possibilities.**

| | Experiment | Repository |
|---|---|---|
| 001 | MIRAGE PLAYGROUND: real-time vision AI dashboard | [Tech-Side-Quest/mirage-playground](https://github.com/Tech-Side-Quest/mirage-playground) |
| **002** | **MIRAGE TRAFFIC MONITOR: this repository** | [Tech-Side-Quest/mirage-traffic-monitor](https://github.com/Tech-Side-Quest/mirage-traffic-monitor) |
| 003 | PROJECT ECHO: a local desk agent that watches, remembers and alerts | [Tech-Side-Quest/project-echo](https://github.com/Tech-Side-Quest/project-echo) |

Watch the experiment. Explore the code. Build something cooler.
