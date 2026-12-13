// TRAFFIC MONITOR configuration: vehicle categories, their colours, the label
// synonyms used to normalise Mirage's open-vocabulary names, and the default
// tracking / counting parameters. Edit this file to change any of them.

// One colour per normalised vehicle category (neo-brutalist palette).
export const VEHICLE_CLASSES = {
  car:           { label: "Car",           color: "#E5FA42" }, // acid yellow
  motorcycle:    { label: "Motorcycle",    color: "#B8B5F5" }, // periwinkle
  bus:           { label: "Bus",           color: "#A8D8FF" }, // sky blue
  truck:         { label: "Truck",         color: "#FF7676" }, // coral
  auto_rickshaw: { label: "Auto-rickshaw", color: "#B9EDC0" }, // mint
  bicycle:       { label: "Bicycle",       color: "#FFD166" }, // amber
  other:         { label: "Other vehicle", color: "#D6D3CB" }, // neutral grey
};
export const CATEGORY_ORDER = Object.keys(VEHICLE_CLASSES);

export const colorOf = (category) => VEHICLE_CLASSES[category]?.color ?? VEHICLE_CLASSES.other.color;
export const labelOf = (category) => VEHICLE_CLASSES[category]?.label ?? category;

// Mirage names objects freely ("car", "yellow car", "van", "pedestrian" ...).
// Exact phrases are looked up first; otherwise the last word (the head noun) is
// used, so "police car" is a car but "car door" is not a vehicle.
export const LABEL_SYNONYMS = {
  car: "car", cars: "car", automobile: "car", sedan: "car", hatchback: "car", suv: "car",
  taxi: "car", cab: "car", jeep: "car", "sports car": "car", "police car": "car",
  motorcycle: "motorcycle", motorbike: "motorcycle", "motor bike": "motorcycle", scooter: "motorcycle",
  "motor scooter": "motorcycle", moped: "motorcycle", "dirt bike": "motorcycle",
  bus: "bus", buses: "bus", minibus: "bus", coach: "bus", "school bus": "bus", "double-decker bus": "bus",
  truck: "truck", lorry: "truck", "pickup truck": "truck", pickup: "truck", tanker: "truck",
  "dump truck": "truck", "tow truck": "truck", "fire truck": "truck", "garbage truck": "truck",
  "auto rickshaw": "auto_rickshaw", "auto-rickshaw": "auto_rickshaw", autorickshaw: "auto_rickshaw",
  "tuk tuk": "auto_rickshaw", "tuk-tuk": "auto_rickshaw", tuktuk: "auto_rickshaw",
  "three-wheeler": "auto_rickshaw", "three wheeler": "auto_rickshaw",
  bicycle: "bicycle", cycle: "bicycle", "push bike": "bicycle",
  // Vehicles with no colour category of their own.
  van: "other", minivan: "other", ambulance: "other", vehicle: "other", trailer: "other",
  tractor: "other", rickshaw: "other", "cycle rickshaw": "other", "e-rickshaw": "other",
};
// "bike" alone could be a bicycle or a motorcycle. It only gets a specific
// category when Mirage's own description says which; otherwise "other".
export const AMBIGUOUS_LABELS = { bike: { motorcycle: /motor|scooter|engine/i, bicycle: /pedal|bicycle|cycle/i } };

// Mirage request used for traffic analysis. conf 0.25 measured best on dense
// traffic: lower values fill the output with pedestrians and fewer vehicles return.
export const MIRAGE_OPTIONS = {
  sections: ["objects"], fields: ["bbox", "score", "mask"], mask_format: "polygons",
  conf: 0.25, max_objects: 64,
};

export const DEFAULTS = {
  minScore: 0.25,          // vehicle confidence threshold applied in the browser
  tracker: {
    iouMatch: 0.2,         // minimum IoU between a predicted track box and a detection
    centerGate: 0.6,       // or: centre distance below 0.6 × the smaller box diagonal (same category)
    maxSizeRatio: 3.0,     // never match boxes whose areas differ more than 3× (stops id switches)
    maxGapS: 0.8,          // a track survives this many source seconds without a detection
    minHits: 3,            // detections needed before a track is "confirmed"
    velocitySmoothing: 0.5,
    duplicateIou: 0.55,    // a new detection overlapping a matched track this much is a duplicate
    trailS: 2.0,           // seconds of history drawn as a trail
  },
  counter: {
    marginPx: 12,          // hysteresis band around the line (source px); Mirage box bottoms jitter ~3 px median, 18 px p90
    direction: "both",     // "both" | "forward" | "reverse"
    refPoint: "bottom",    // bottom-centre of the box: where the vehicle meets the road
    dedupeWindowS: 1.0,    // a second crossing this close in time and space is suppressed
    dedupeRadius: 0.5,     // × the crossing vehicle's box width
  },
};
