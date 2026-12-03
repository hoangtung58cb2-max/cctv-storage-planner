# Product catalog: shared schema

Used by the desktop app "CCTV Storage Planner" (Electron) to let users browse and compare
Axis, Hanwha Vision and Advidia products without opening each vendor's product selector.

Each brand has:
- `catalog/fetchers/<brand>.js` — CommonJS module, Node built-ins + `node-html-parser` only.
- `catalog/data/<brand>.json` — the output of running that fetcher once.

Brand keys: `axis`, `hanwha`, `advidia`.

## Fetcher module contract

```js
// catalog/fetchers/<brand>.js
module.exports = { fetchCatalog };
async function fetchCatalog({ fetch = globalThis.fetch, log = () => {}, delayMs = 350, limit = Infinity } = {}) {
  // returns the JSON object below
}
if (require.main === module) { /* CLI: run and write catalog/data/<brand>.json, print a summary */ }
```

- `fetch` is injected (the app passes Electron's `net.fetch`). Use only `fetch(url, { headers })` and
  `res.ok / res.status / res.text() / res.json()`.
- Be polite: sequential or concurrency ≤ 2, wait `delayMs` between requests, respect robots.txt,
  honest User-Agent `CCTVStoragePlanner/1.0 (product catalog)`. Never spoof a browser UA, never bypass
  bot protection. If a site blocks automated access, stop and report it.
- One product failing must not fail the whole run: log and skip.
- `log(msg)` for progress lines (the app shows them to the user).
- In this build container run with `NODE_USE_ENV_PROXY=1 node catalog/fetchers/<brand>.js`
  (Node's fetch needs that flag to use the HTTPS proxy).

## Output JSON

```jsonc
{
  "brand": "axis",
  "brandName": "Axis Communications",
  "source": "https://www.axis.com/...",          // where the list came from
  "fetchedAt": "2026-12-03T03:30:00Z",
  "info": {                                       // brand-level warranty and support, from the vendor's own pages
    "warranty": { "summary": "5 năm cho hầu hết camera", "details": "short English or Vietnamese text", "url": "https://..." },
    "support": {
      "portal": "https://...",                    // support / help center
      "rma": "https://..." ,                      // RMA / repair, null if none
      "firmware": "https://...",                  // firmware / software downloads
      "contact": "https://...",                   // contact page
      "phone": null,                              // only if published on the vendor site
      "notes": "short text, e.g. regional support, partner program"
    }
  },
  "products": [ Product, ... ]
}
```

### Product

```jsonc
{
  "id": "axis:axis-p3268-lve",                    // "<brand>:<slug>", unique
  "brand": "axis",
  "model": "AXIS P3268-LVE",                      // exact model name
  "name": "AXIS P3268-LVE Dome Camera",           // marketing name / title
  "category": "dome",                             // see list below
  "series": "P32",                                // null if unknown
  "url": "https://...",                           // product page
  "image": "https://...",                         // absolute URL of the main product photo (jpg/png/webp)
  "datasheet": "https://...pdf",                  // null if not found
  "desc": "1–2 sentence description from the vendor page (English is fine)",
  "highlights": ["Up to 4K resolution", "..."],   // up to 5 short bullets from the vendor page, may be []
  "warranty": "5 years",                          // product-specific if the page states it, else null (brand info applies)
  "discontinued": false,
  "specs": { ... }                                // see below; omit or null anything not found
}
```

`category` must be one of:
`dome`, `bullet`, `turret`, `box`, `ptz`, `panoramic` (fisheye / 180° / 360°), `multisensor`,
`thermal`, `modular` (modular, covert, mini, pinhole), `specialty` (explosion-protected, onboard, positioning, other),
`nvr` (NVR / recorder / storage appliance).

Scope: all current network cameras and NVRs/recorders of the brand. Skip accessories, mounts,
access control, audio, intercom, software licenses. Skip discontinued products if the site marks them.

### specs (cameras)

| key | type | example |
|---|---|---|
| resolution | string `WxH` | `"3840x2160"` |
| mp | number | `8` |
| sensor | string | `"1/1.8\" progressive scan RGB CMOS"` |
| lens | string | `"4.3–8.6 mm, F1.7, varifocal, remote zoom and focus"` |
| fov | string | `"Horizontal 99°–54°"` |
| maxFps | number (at max resolution) | `30` |
| codecs | string[] | `["H.264","H.265","MJPEG"]` |
| smartCodec | string | `"Zipstream"`, `"WiseStream III"`, `"H.265+"` |
| wdr | string | `"Forensic WDR, 120 dB"` |
| irRange | number (meters) | `40` |
| ir | string | `"OptimizedIR, 40 m"` |
| lowLight | string | `"Color: 0.08 lux, B/W: 0 lux with IR"` |
| analytics | string (short) | `"AXIS Object Analytics, people/vehicle classification"` |
| audio | string | `"Built-in mic, line in/out"` |
| io | string | `"1 input, 1 output"` |
| edgeStorage | string | `"microSD up to 1 TB"` |
| power | string | `"PoE IEEE 802.3at Type 2 Class 4"` |
| protection | string[] | `["IP66","IP67","IK10","NEMA 4X"]` |
| temp | string | `"-40 °C to 60 °C"` |
| dimensions | string | `"Ø 154 x 118 mm"` |
| weight | string | `"1.2 kg"` |

### specs (NVR / recorders)

| key | type | example |
|---|---|---|
| channels | number | `16` |
| bandwidthIn | string | `"256 Mbps"` |
| hddBays | number | `4` |
| maxStorage | string | `"4 x 16 TB"` |
| raid | string | `"RAID 0/1/5/6/10"` |
| poePorts | number | `16` |
| videoOut | string | `"HDMI 4K, VGA"` |
| decoding | string | `"H.265/H.264, up to 12MP"` |
| power, protection, temp, dimensions, weight | as above | |

Never invent values. If the vendor page does not state something, leave it out.
Keep strings short (≤ 120 characters); they are shown in a comparison table.
