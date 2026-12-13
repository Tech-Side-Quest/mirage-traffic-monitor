# Mirage benchmark: measured on this machine

Generated 2026-12-09 20:16:54 IST by `scripts/benchmark.py`. 40 measured runs per configuration after 5 warm-up runs; timer `time.perf_counter_ns()`.

> These are **not** the official Samsung Galaxy S26 figures (74 ms NPU / 107 ms CPU). Every number below was measured locally.

## Machine and model

| | |
|---|---|
| CPU | Apple M4 (4P + 6E cores) |
| Memory | 16 GB |
| OS | macOS 27.2.1 |
| Python | 3.13.4 |
| cactus-compute | 4.3.0 |
| Parameters (counted from .cact) | 51,258,312 |
| Weights on disk | 21,611,043 bytes (21.6 MB) |
| Checksum verified | True |
| Backend | CPU · ARM64 NEON; engine links only libcactus.dylib, libc++.1.dylib, libSystem.B.dylib |
| Engine threads | 4 |
| Load average (1/5/15 min) at start → end | [5.26, 9.4, 12.02] → [8.9, 9.08, 11.19] |
| Power source | battery |

### Quantisation (from the .cact tensor directory)

| Storage | Tensors | Parameters | Share | Bytes |
|---|---:|---:|---:|---:|
| cq2 | 159 | 42,775,680 | 83.5% | 11,366,098 |
| cq4 | 4 | 4,642,304 | 9.1% | 2,393,688 |
| fp16 | 633 | 3,829,173 | 7.5% | 7,658,346 |
| fp32 | 9 | 11,155 | 0.0% | 44,620 |
| raw | 1 | 0 | 0.0% | 109,283 |

## Cold start (fresh process each)

| Run | import ms | init ms | first inference ms | second inference ms | RSS MB |
|---|---:|---:|---:|---:|---:|
| 1 | 55.11 | 22.5 | 167.93 | 172.75 | 194 |
| 2 | 64.4 | 17.01 | 147.6 | 150.41 | 194 |
| 3 | 60.59 | 16.15 | 205.84 | 147.34 | 194 |

## Warm latency by preset (model API call only)

| Preset | Image | Res | Mean | Median | P95 | Min | Max | Inf/s | CPU cores busy | Objects | Text |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| performance | coco_street.jpg | 640x426 | 171.28 | 174.28 | 230.74 | 99.44 | 260.46 | 5.84 | 3.57 | 23 | 0 |
| performance | coco_cats.jpg | 640x480 | 105.57 | 94.69 | 144.66 | 79.2 | 183.7 | 9.47 | 3.75 | 5 | 0 |
| performance | coco_stopsign.jpg | 375x500 | 200.95 | 178.21 | 287.9 | 122.1 | 530.69 | 4.98 | 3.38 | 8 | 0 |
| performance | synthetic_text.png | 960x640 | 137.47 | 129.23 | 181.59 | 111.5 | 199.12 | 7.27 | 3.52 | 6 | 0 |
| balanced | coco_street.jpg | 640x426 | 219.01 | 218.54 | 309.37 | 150.15 | 316.88 | 4.57 | 3.59 | 23 | 0 |
| balanced | coco_cats.jpg | 640x480 | 103.65 | 93.88 | 146.42 | 85.08 | 253.51 | 9.65 | 3.73 | 5 | 0 |
| balanced | coco_stopsign.jpg | 375x500 | 255.77 | 263.96 | 330.97 | 172.93 | 398.01 | 3.91 | 3.61 | 8 | 1 |
| balanced | synthetic_text.png | 960x640 | 153.88 | 131.9 | 214.65 | 111.91 | 237.41 | 6.5 | 3.78 | 6 | 3 |
| full | coco_street.jpg | 640x426 | 223.52 | 195.16 | 320.48 | 170.11 | 347.99 | 4.47 | 3.74 | 23 | 0 |
| full | coco_cats.jpg | 640x480 | 153.99 | 159.28 | 200.87 | 107.5 | 224.76 | 6.49 | 3.74 | 5 | 0 |
| full | coco_stopsign.jpg | 375x500 | 269.27 | 284.22 | 340.91 | 190.06 | 354.12 | 3.71 | 3.73 | 8 | 1 |
| full | synthetic_text.png | 960x640 | 186.13 | 159.41 | 285.8 | 128.11 | 346.62 | 5.37 | 3.57 | 6 | 3 |

## Thread sweep (full preset, coco_street.jpg)

| Threads | Median ms | P95 ms | Inf/s |
|---:|---:|---:|---:|
| 1 | 387.72 | 418.86 | 2.57 |
| 2 | 264.25 | 375.46 | 3.45 |
| 4 | 199.56 | 326.99 | 4.26 |
| 6 | 349.59 | 466.46 | 2.73 |
| 10 | 573.19 | 662.39 | 1.72 |
| 0 (auto) | 299.75 | 471.5 | 3.15 |

## Input resolution (full preset): stages separated

| Input | JPEG bytes | JPEG encode ms | Decode ms | Model median ms | Model P95 ms |
|---|---:|---:|---:|---:|---:|
| 320x213 | 13,805 | 0.28 | 0.36 | 281.01 | 334.84 |
| 480x320 | 25,873 | 0.55 | 0.69 | 367.54 | 542.71 |
| 640x426 | 41,739 | 0.85 | 1.03 | 269.35 | 358.6 |
| 960x639 | 78,526 | 1.65 | 1.89 | 266.85 | 311.34 |
| 1280x852 | 121,825 | 3.11 | 3.4 | 300.45 | 458.93 |

## Sustained (60 s back-to-back, full preset)

216 inferences, **3.6 inferences/s**. Median first 10 s: 267.54 ms; last 10 s: 289.92 ms; overall P95 382.51 ms.

## Memory (RSS of the benchmark process)

- before_load: 38.2 MB
- after_load: 118.1 MB
- after_presets: 142.4 MB
- peak_end: 155.7 MB

## Notes and limitations

- Latency here is the `Mirage.describe()` call only. Browser capture, JPEG encode, WebSocket transport, server decode and canvas rendering are measured separately, live, in the dashboard.
- Latency depends on scene content: the decoder generates the reasoning trace and object references token by token, so busy scenes take longer than empty ones.
- The engine runs on the CPU. No GPU / Metal / Neural Engine path is linked into this engine build, so none is used.
- The MacBook Air is fanless; long sessions can throttle. Compare the first and last 10 s above.
