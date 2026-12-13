# Mirage Traffic Monitor: technical notes

How the Traffic Monitor works, what was measured on the test clip, and what has not been validated.

> [!IMPORTANT]
> **Counting accuracy has not been validated against a manual ground-truth count.** The numbers in section 2 are measured application outputs on one 15 s clip. The visual spot-check of individual events is not a validation. Use the app's **08 / Validation** panel with your own manual count to validate it on your footage.

Open it at **http://localhost:8000/traffic** after `./start.sh`.

---

## 1. Implementation

### What was built

| Piece | Where | What it does |
|---|---|---|
| Traffic Monitor page | `frontend/traffic.html`, `frontend/css/traffic.css` | Separate page with the same masthead, toolbar, split panel, drawers and presentation stage as the Explorer |
| Traffic logic | `frontend/js/traffic/*.js` (13 modules) | Video loading, Mirage runner, label normalisation, tracking, line counting, analytics, rendering, charts, export |
| Backend | `backend/server.py` (+6 lines) | One new route, `GET /traffic`. Inference, `/ws` and the model are unchanged |
| Explorer | `frontend/index.html` (+4), `frontend/css/app.css` (+5) | Only the **Explorer \| Traffic** link was added to the header. `main.js` is untouched |
| Tests | `tests/traffic.test.mjs` (20 tests), `tests/test_backend.py` (+1) | Deterministic tests on synthetic detections; route test |
| End-to-end check | `scripts/traffic_check.py` | Drives the real page in headless Chrome with your video |

The Traffic Monitor is a **separate page** instead of a third mode inside `main.js`. The Explorer's controller has global keyboard shortcuts and camera state that would clash with video playback. Keeping it separate means the Explorer works exactly as before, and the traffic code stays in its own folder.

### Data flow

```
your video file ──► <video> in the browser tab (object URL: never uploaded)
                      │  seek to frame k, draw it, encode JPEG
                      ▼
                 existing /ws protocol ──► local FastAPI ──► Mirage.describe(objects: bbox, score, mask; conf 0.25)
                      ▲                                         │
                      └──────────── result for frame k ◄────────┘
                      ▼
 parseDetections → filterVehicles → Tracker → LineCounter → analytics → canvas + panels + CSV/JSON
     (0..1000 grid → source px)   (IoU + motion)   (side change)
```

Every analysed frame is stored as a **sample**: the JPEG Mirage saw, Mirage's objects and timings. Tracks, crossings and every number on screen are **derived** from the stored samples by deterministic code (`TrafficAnalysis` in `analysis.js`). As a result:

- **Results are always drawn on their own frame.** The viewport draws the stored JPEG of the analysed frame together with that frame's boxes. It never puts old predictions on a newer frame; if the playhead is beyond what has been analysed, it shows the raw video with a **NOT ANALYSED** badge.
- **Moving the line or changing a threshold re-counts instantly** from stored detections, without re-running Mirage.
- **Replaying can never double-count.** Counts are read "as of" the playhead time from the stored events, not incremented again.

### Two analysis modes

| | **Accurate** (default) | **Preview** |
|---|---|---|
| Frames | Every frame, or 15 / 10 / 5 fps, in order | Newest frame whenever Mirage is free |
| Skipped frames | None: each planned frame is seeked, analysed and awaited | Counted from frame-index gaps and shown (*Skipped*, badge, count note) |
| Timestamps | Exact presented-frame time from `requestVideoFrameCallback` | Same |
| Use it for | Counting | A quick look while playing |

### What Mirage can identify on traffic (measured)

Mirage is open-vocabulary: it names objects freely. Over all 462 frames of the test clip it returned 16,385 objects. The most frequent labels: `car` 11,219 · `pedestrian` 1,751 · `person` 854 · `tree` 647 · `building` 585 · `bus` 378 · `taxi` 201 · `street` 188 · `van` 114 · `sign` 86 · `truck` 76 · `traffic cone` 64 · `yellow taxi` 57. It never returned `auto-rickshaw`, `motorcycle`, `scooter` or `bicycle` on this clip.

What this means, verified by looking at the frames:
- **Auto-rickshaws are labelled `car`** (sometimes `taxi`, `yellow taxi` or `bus` in a single frame). They are counted as Car.
- **Two-wheeler riders are usually labelled `pedestrian`/`person`**, which are not vehicles, so most two-wheelers are not counted at all. Some are boxed as `car` and counted as Car.
- During development Mirage was also asked to classify vehicle crops with a `form` enum (car / auto-rickshaw / motorcycle / …). It answered "car" for real autos too, with an auto-rickshaw probability of 0.08–0.18, so this approach was not used.

The categories are therefore **not forced**. A label is mapped only through an explicit synonym table (`LABEL_SYNONYMS` in `config.js`); `bike` becomes Motorcycle or Bicycle only when Mirage's own description says which, and otherwise Other. All seven colour categories are kept because Mirage does output `motorcycle`, `bus`, `truck` and `bicycle` on other footage. Their counts stay at 0 when Mirage does not name them. *Settings → Label → category mapping* lists every label Mirage returned for the loaded video and where it went.

### Tracking: what was evaluated and why this one

| Method | What it does | Verdict for this app |
|---|---|---|
| Centroid tracking | Match nearest centres | Breaks in dense traffic: neighbours are closer than one frame's motion |
| IoU matching | Match boxes that overlap | Good at 30 fps, where boxes overlap strongly between frames; weak at 5 fps |
| Hungarian assignment | Globally optimal one-to-one matching | With ≤ 64 boxes, greedy best-IoU-first gives practically the same pairs with 6 lines of code |
| Kalman filter | Predicts position with a motion model | The main error source here is Mirage resizing boxes, not motion noise; a two-term velocity average gives the prediction we need |
| SORT | Kalman + IoU + Hungarian | ✔ the model for this design, simplified |
| ByteTrack | SORT plus a second pass over low-score boxes | Mirage at low confidence floods the output with pedestrians and returns fewer vehicles, so the second pass adds noise |

**Chosen: a simplified SORT-style tracker** (`tracker.js`, no second neural network):
1. predict each track's box with a smoothed constant velocity;
2. score track–detection pairs by IoU, with a centre-distance fallback for the same category;
3. reject pairs whose box areas differ by more than 3× (a vehicle cannot change size abruptly);
4. assign greedily, best overlap first;
5. confirm a track after 3 hits; retire it after 0.8 s of source time without a detection (so it tolerates missed detections at any analysis fps);
6. suppress a second box on an already-tracked vehicle (`duplicateIou`);
7. take the category from a confidence-weighted vote over the whole track.

**Detecting is not counting.** Mirage returns about 27 vehicle boxes per frame on this clip (median; min 6, max 48). Across 462 frames that is over 12,000 boxes, not 12,000 vehicles. The tracker links boxes into tracks; only *confirmed tracks that cross the line* are counted, once each. The dashboard keeps three numbers apart: **Visible** (boxes in this frame), **Active / Unique tracks** (the same vehicle across frames) and **Crossings** (counted vehicles).

**One real fix found while testing.** In the first version, the centre-distance fallback let a large box jump onto a smaller box next to it (an ID switch). Because the box's bottom edge jumped upward, this produced false "reverse" counts: 24 of 49 crossings were reverse. Two changes fixed it:
- a **size gate**: pairs whose box areas differ by more than 3× are never matched;
- a **centre gate based on the smaller box**.

Reverse crossings fell to 8 of 37. The remaining reverse counts are partly real: the left carriageway behind the fence carries traffic away from the camera. A unit test (`size gate: …`) now covers this case.

### Counting geometry

For a line from A to B and a point P (the bottom-centre of a vehicle's box, where it meets the road), the 2-D cross product

`(B − A) × (P − A) = (Bx − Ax)(Py − Ay) − (By − Ay)(Px − Ax)`

is positive on one side of the line, negative on the other and zero on it. Divided by |AB| it is the signed distance in pixels (`signedDistance` in `geometry.js`). A vehicle is counted when its side changes between two analysed frames, with these safeguards:
- only **confirmed** tracks, and only frames where the track was actually detected;
- a **hysteresis band** of ±12 px around the line. A point inside the band keeps its old side. The 12 px comes from the measured jitter of Mirage's box bottoms on this clip: a median of 3 px between consecutive frames and 18 px at the 90th percentile;
- a track's **first side is set only outside the band**, so a vehicle that first appears on or past the line is never counted;
- the movement must cut the **drawn segment**, not its infinite extension (`crossingParam` gives where along A→B the path crosses);
- **once per track**. A second crossing in the same direction within 1 s and half a box width is recorded as a suppressed possible duplicate (an ID switch), not counted.

*Forward* is the side the arrow on the line points to (the positive cross-product side). **Swap** flips A and B, and the **Direction** control counts both directions, forward only, or reverse only. The line is stored in source-video pixels, so resizing the window or the panel never moves it.

### Analytics: definitions

- **Vehicles counted:** confirmed line crossings up to the playhead, in total, per category, per direction, and per category and direction.
- **Veh / min:** crossings ÷ minutes of analysed video up to the playhead. **Rolling / min** uses the last 60 s, or the whole clip if it is shorter. On a 15 s clip both are extrapolations from 15 s; the presentation tile shows the window (`VEH / MIN · 7 S`).
- **Flow:** crossings per time bin, stacked by category; the bin width adapts to the clip length (at most 30 bars). **Cumulative:** a step line of the running total.
- **Tracking quality, measured without ground truth:** tracks created, tracks confirmed, short-lived tracks, *possible ID switches* (a track ends and another starts at the same place within 0.5 s), duplicate boxes merged and duplicate crossings rejected.
- **Not shown on purpose:** speed and density. Both need calibration (metres per pixel, road area) that an uncalibrated clip does not have.

### Privacy

- The video is opened with a browser object URL. Frames are encoded inside the tab and sent only to the local backend on `127.0.0.1`. Nothing is uploaded anywhere.
- The test clip is a third-party YouTube Short with readable licence plates. It is **not** in the repository, and no screenshots of it are committed. Clips, recordings and exports are git-ignored: `*.mp4 *.mov *.m4v *.mkv *.avi *.webm`, `traffic-videos/`, `traffic-shots/`, `mirage-traffic-*`.
- **To use your own video:** film from a fixed position (a tripod or a balcony rail) with the road crossing the frame. Put the file anywhere outside the repo (or in `traffic-videos/`) and use **Upload video**. Avoid publishing footage where licence plates or faces are readable.

---

---

## 2. Measured results

**Conditions:** Apple M4 (4 performance + 6 efficiency cores), 16 GB RAM, macOS 27.2, AC power. Mirage on the CPU (ARM64 NEON, 4 threads). The page ran in headless Chrome 158 driven by `scripts/traffic_check.py`. **Background load was present:** macOS storage-management services (~120% CPU) and a local database server (~48% CPU) were running. Latencies below are therefore higher than on an idle machine. The fastest single frame took 97.8 ms, which matches the ~97 ms median measured earlier on this clip with direct engine calls.

**Clip:** 720×1280 portrait, 29.93 fps (measured in the browser; ffprobe reports 13860/463), 15.43 s, 462 frames. Dense Delhi traffic, hand-held camera with a tilt around 6–9 s. Mirage options: `objects`, fields `bbox, score, mask`, polygons, conf 0.25, max 64 objects; JPEG quality 0.85 at 720×1280.

### Performance (measured, final run)

| Metric | Accurate, every frame | Preview (real time, 1×) |
|---|---|---|
| Frames analysed | 462 / 462 (0 skipped) | 78 (378 skipped, 83%) |
| **Mirage model time**, avg / p95 | **163.5 / 249.5 ms** (median 162.4, min 97.8, max 362.9) | 152 / 207 ms |
| End-to-end per frame (seek → result → tracking) | 206.3 ms avg | 166 ms avg |
| Breakdown, avg ms | seek 27.2 · JPEG 9.4 · WebSocket 2.9 · queue 0.05 · decode 2.5 · **Mirage 163.5** · JSON 0.14 · tracking 0.13 | JPEG 8.3 · WS 2.6 · decode 2.1 · Mirage 152 · tracking 0.2 |
| Tracking + counting time | 0.1–0.3 ms per frame (in the browser) | 0.2 ms |
| Processed fps | 4.85 fps (95.3 s wall for 15.4 s of video) | 4.9 fps |
| Source fps | 29.93 | 29.93 |
| Backend RSS / CPU | 144 MB / 283% (≈ 2.8 cores) | 147 MB / 295% |
| Stored analysed frames (browser) | 60.2 MB (≈ 130 KB per frame) | 10.2 MB |

Mirage takes about 80% of each frame's time. The app's own overhead (seek, JPEG encode, transport, tracking) is about 43 ms per frame, most of it the frame-accurate seek.

### Counting outputs (measured, accuracy NOT validated)

| Setting | Crossings | Forward / reverse | Suppressed duplicates |
|---|---|---|---|
| Default line (full width, 62% height), both directions | **37** | 29 / 8 | 9 |
| Same clip, **first tracker version** (no size gate) | 49 | 25 / 24 | 12 |
| Line across the near carriageway only (A 215,794 → B 715,794) | 31 | 26 / 5 | 10 |
| Same line, *Forward only* | 27 | 27 / – | – |
| Preview mode, default line | 18 | 16 / 2 | 2 |
| After **Replay** at 2× (accurate results) | 37 (unchanged) | 29 / 8 | 9 |

Results were identical across two independent accurate runs: the same 37 crossings and the same label counts. The exported JSON re-derives to the same 37 events offline.

### Figures in the Tech Side Quest video (not reconciled)

The Experiment 002 video narrates **34 crossings (33 cars, 1 bus)**. That figure does **not** come from the runs in the table above, and the difference has **not been reconciled**. Here is what the recorded material shows (checked 2026-12-14 against the screen recording used in the video):

| Source | Counting line | Count shown |
|---|---|---|
| Runs in this document (headless, `scripts/traffic_check.py`) | Default: full width at 62% of the frame height | 37 (29 forward / 8 reverse) |
| Runs in this document | Near carriageway only, A 215,794 → B 715,794 | 31 (26 / 5) |
| Screen recording, opening segment (interactive, Accurate · Every frame) | Hand-drawn, full width, about 48% of the frame height | 11 at 4.74 s, then 14 (13 car, 1 bus) at 5.64 s; the segment ends there, part-way through the clip |
| Screen recording, later segment | Re-drawn lower, about 70% of the frame height; the app re-counted from stored detections | 28 at the end of the clip, 15.43 s (23 forward / 5 reverse, all Car) |
| Video narration and results card | Not shown | 34 (33 cars, 1 bus) |

All of these use the same 15.43 s clip and the same model. The counts differ mainly because the **counting line is in a different place**: a line higher in the frame crosses a different set of tracks, including the one bus. The line heights for the recording are read approximately from its frames.

The 34 does not appear on any dashboard frame of the recording, and no exported CSV or JSON containing it was found. Its exact line and settings are therefore unknown. A full-clip count on the opening segment's higher line would also include the bus, which is consistent with "1 bus", but that was not verified. **The figures come from different recorded outputs. None of them is validated.**

**Tracking quality (default line, accurate):**
- tracks created: 767
- confirmed: 457
- short-lived (never confirmed): 310
- possible ID switches: 72
- duplicate boxes merged: 218
- median confirmed track length: 0.87 s

Confirmed tracks far outnumber the vehicles in the clip. That means fragmentation: Mirage's boxes for the same vehicle change size and drop out between frames, and the hand-held camera moves. This is the main source of error.

### Visual spot-check (not a validation)

Every counted crossing on the near-carriageway line (31 events, final run) was rendered as a crop of its frame with the box and the line and classified by eye. **This is an AI assistant's spot-check, not a manual ground-truth count, and it says nothing about missed vehicles (recall).**

| Result | Events |
|---|---|
| Real vehicle crossing in the right direction | 20 (cars, autos, an ambulance, a van, three two-wheelers) |
| Wrong | 7: two static roadside objects (divider, a sand pile) that "moved" because the camera moved; five reverse counts on this one-way carriageway (camera tilt or a box changing size; one of them on a vehicle already counted forward) |
| Unclear | 4 (partial or merged boxes at the frame edge) |

Every counted vehicle was labelled **Car**, including autos, two-wheelers, the ambulance and the van. This is Mirage's labelling (section 1), so the per-category split is **not meaningful on this clip**.

### Not validated / not measured

- **Counting accuracy (precision, recall, per-category error): not validated.** No manual reference count was available. Use **08 / Validation**: enter your per-category counts, or mark each crossing with **+ Fwd / + Rev** while stepping through. The app then reports missed and extra vehicles, error %, precision and recall.
- **ID-switch rate** is a heuristic (*possible* switches); a true rate needs annotated tracks.
- Results are from **one clip** with a hand-held camera; a fixed camera should do better, but that is untested.
- No speed, density or occupancy figures, by design.

---
