# Screenshot provenance

Every screenshot in this folder was captured from the real app, with the real Mirage
model producing every box, mask, label, OCR string and timing. Nothing was retouched
or injected.

* **Input.** No webcam footage was recorded. Headless Chrome was fed a fake camera
  stream (`--use-file-for-fake-video-capture`) made from one still photo, cropped to
  1280×720. The camera dropdown was relabelled "Demo camera · CC0 photo" so that the
  local file path of that stream does not appear.
* **Photos.** `samples/demo_desk.jpg` (Lauren Mancke, CC0) and
  `samples/demo_cafe_menu.jpg` (Peter Miranda, CC0). The two passers-by in the café
  photo are out of focus and seen from behind.
* **Machine.** MacBook Air, Apple M4, 16 GB, macOS, Cactus engine on the CPU with 4 threads.
* **Timings.** Latency figures in a screenshot are single live readings from that
  moment. They are not benchmark averages. Formal numbers are in `benchmarks/RESULTS.md`.
* **Model mistakes are left in.** For example, crumpled paper is labelled "leaf", and
  the handwritten chalk menu is mostly misread by the OCR.

| File | What it shows |
|---|---|
| `dashboard.png` | Full preset, desk photo, 1920×1080 |
| `inspection-pinned.png` | An object pinned from the Objects panel; the other detections dimmed |
| `raw-json.png` | Raw Output drawer: the unmodified `describe()` JSON with its options |
| `ocr-handwriting.png` | Café photo: OCR on handwritten chalk (a limitation) and a relation graph |
| `presentation-landscape.png` | Presentation mode, 16:9 (1920×1080) |
| `presentation-portrait.png` | Presentation mode, 9:16 (1080×1920) |
