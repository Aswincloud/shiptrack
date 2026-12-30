#!/usr/bin/env python3
"""Makes src/lib/map/india.ts and src/lib/map/towns.ts for the parcel map.

Run by hand when the data should be refreshed:

    python3 scripts/build-map-data.py <folder>

with these files in <folder>:
  IN.txt                                      GeoNames, CC BY 4.0
      https://download.geonames.org/export/dump/IN.zip
  ne_10m_admin_0_countries_ind.geojson        Natural Earth, public domain
  ne_10m_admin_1_states_provinces.geojson
      https://github.com/nvkelso/natural-earth-vector/tree/master/geojson

The country outline must be the "_ind" file: India's own view of its borders,
with all of Jammu, Kashmir and Ladakh. Indian law requires that of maps shown in
India, and the default Natural Earth file splits them.
"""
import json, math, sys
from pathlib import Path

SRC, OUT = Path(sys.argv[1]), Path(__file__).resolve().parent.parent / "src/lib/map"
MIN_PEOPLE = 20_000

# GeoNames' region numbers as the state codes couriers write.
STATE = {"25": "TN", "22": "PY", "19": "KA", "02": "AP", "40": "TG", "13": "KL", "16": "MH", "09": "GJ", "07": "DL", "10": "HR",
         "36": "UP", "39": "UK", "23": "PB", "24": "RJ", "35": "MP", "28": "WB", "34": "BR", "38": "JH", "37": "CG", "21": "OD",
         "03": "AS", "11": "HP", "12": "JK", "41": "LA", "05": "CH", "33": "GA", "18": "ML", "17": "MN", "31": "MZ", "20": "NL",
         "29": "SK", "26": "TR", "30": "AR", "01": "AN", "14": "LD", "52": "DN"}


def project(lon, lat):
    """Web Mercator, 20 units to a degree. The same sum is in india.ts."""
    y = lambda a: math.degrees(math.log(math.tan(math.pi / 4 + math.radians(a) / 2)))
    return (lon - 68) * 20, (y(37.2) - y(lat)) * 20


def simplify(points, tolerance):
    keep, todo = {0, len(points) - 1}, [(0, len(points) - 1)]
    while todo:
        a, b = todo.pop()
        (x1, y1), (x2, y2) = points[a], points[b]
        length, worst, at = math.hypot(x2 - x1, y2 - y1), tolerance, None
        for i in range(a + 1, b):
            x, y = points[i]
            d = abs((x2 - x1) * (y1 - y) - (x1 - x) * (y2 - y1)) / length if length else math.hypot(x - x1, y - y1)
            if d > worst:
                worst, at = d, i
        if at is not None:
            keep.add(at)
            todo += [(a, at), (at, b)]
    return [points[i] for i in sorted(keep)]


def path(file, wanted, tolerance):
    out = []
    for f in json.loads((SRC / file).read_text())["features"]:
        if not wanted(f["properties"]):
            continue
        g = f["geometry"]
        for polygon in g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]:
            ring = [tuple(p[:2]) for p in polygon[0]]
            if max(p[0] for p in ring) - min(p[0] for p in ring) < 0.15:
                continue
            half = len(ring) // 2
            points = simplify(ring[: half + 1], tolerance)[:-1] + simplify(ring[half:], tolerance)
            if len(points) >= 5:
                out.append("M" + "L".join("%.1f %.1f" % project(*p) for p in points) + "Z")
    return "".join(out)


outline = path("ne_10m_admin_0_countries_ind.geojson", lambda p: p.get("ADM0_A3") == "IND", 0.03)
# Without the two whose lines in this file follow the control lines.
states = path("ne_10m_admin_1_states_provinces.geojson",
              lambda p: p.get("adm0_a3") == "IND" and p.get("iso_3166_2") not in ("IN-JK", "IN-LA"), 0.04)
(OUT / "india.ts").write_text(f"""// Made by scripts/build-map-data.py from Natural Earth (public domain), using
// India's own view of its borders. Don't edit, and don't swap in another outline.

/** Where a place is on the drawing: Web Mercator, 20 units to a degree. */
export function project(lon: number, lat: number): [x: number, y: number] {{
  const y = (a: number) => (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (a * Math.PI) / 360));
  return [(lon - 68) * 20, (y(37.2) - y(lat)) * 20];
}}

export const INDIA = "{outline}";
export const STATES = "{states}";
""")

towns = {}
for line in (SRC / "IN.txt").open(encoding="utf8"):
    f = line.rstrip("\n").split("\t")
    people = int(f[14] or 0)
    if f[6] != "P" or f[7] == "PPLX" or f[10] not in STATE or (people < MIN_PEOPLE and f[7] not in ("PPLA", "PPLA2", "PPLC")):
        continue
    name = f[2].strip()
    if ";" in name or "," in name or not name.isascii():
        continue
    town = (name, STATE[f[10]], round(float(f[5]), 2), round(float(f[4]), 2), max(1, round(people / 1000)))
    key = (name.lower(), town[1])
    if key not in towns or towns[key][4] < town[4]:
        towns[key] = town
rows = sorted(towns.values(), key=lambda t: (-t[4], t[0]))
(OUT / "towns.ts").write_text(f"""// Made by scripts/build-map-data.py from GeoNames (geonames.org, CC BY 4.0).
// Indian towns of {MIN_PEOPLE:,} people or more and district headquarters, biggest first:
// name, state, longitude, latitude, thousands of people. Don't edit.
export const TOWNS =
  "{';'.join(','.join(str(x) for x in t) for t in rows)}";
""")
print(len(rows), "towns,", len(outline), "+", len(states), "characters of outline")
