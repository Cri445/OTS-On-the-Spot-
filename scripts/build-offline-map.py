#!/usr/bin/env python3
"""
Builds the data of the offline map: the map the app draws by itself wherever
real map tiles cannot be loaded (see src/lib/offline-map.ts).

It reads single tiles out of the Protomaps basemap of the whole OpenStreetMap
planet, keeps what the offline map shows, and writes compact files to
src/lib/offline-map-data/:

  world.bin       land, large lakes, country borders and the names of
                  countries, seas and the largest cities, for the whole Earth
  <city>.bin      one per demo city (DEMO_CITIES in server/config.ts), at
                  three levels of detail: the region with its coast, lakes
                  and motorways, the wider area of the city with water, green
                  and main roads, and a box of about 9 km by 9 km around the
                  centre with every street
  index.ts        which files there are and what area each one covers
  SOURCES.md      where the data is from, when it was read, and its licence

How to run it (needs Python 3.10 or newer and a network connection):

  python3 -m venv /tmp/offline-map-venv
  /tmp/offline-map-venv/bin/pip install pmtiles mapbox-vector-tile shapely
  /tmp/offline-map-venv/bin/python scripts/build-offline-map.py --cache /tmp/offline-map-cache

Every tile that was fetched is kept in the cache folder, so a second run asks
the server for nothing. About 1,300 small requests are made on the first run,
one at a time, which takes some ten minutes. Commit the files it writes:
building the app needs no network.

The numbers that decide how much detail is kept (and so how big the files get)
are in LEVELS and WORLD below.
"""

import argparse
import datetime
import gzip
import math
import os
import re
import struct
import sys
import time
import urllib.request

import mapbox_vector_tile
import shapely
from pmtiles.reader import Reader
from shapely import affinity
from shapely.geometry import LineString, MultiLineString, MultiPolygon, Polygon, box, shape
from shapely.geometry.polygon import orient

ARCHIVE = 'https://s3.us-west-2.amazonaws.com/us-west-2.opendata.source.coop/protomaps/openstreetmap/v4.pmtiles'
USER_AGENT = 'ots-demo-data/1.0'
REPO = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
OUT = os.path.join(REPO, 'src', 'lib', 'offline-map-data')
EARTH = 40075016.686  # metres around the equator
EXTENT = 4096  # units across one tile of the archive

# What a file is made of. The same numbers are in src/lib/offline-map-format.ts.
FORMAT_VERSION = 1
LAND, WATER, GREEN, TINT, PLAZA, PIER = 1, 2, 3, 4, 5, 6
MOTORWAY, RAMP, MAIN, STREET, MINOR, PEDESTRIAN, RAIL, BORDER, DISPUTED, WATERWAY = 10, 11, 12, 13, 14, 15, 16, 17, 18, 19
TUNNEL = 32  # added to a road's number when it runs underground
COUNTRY, CITY, TOWN, DISTRICT, NEIGHBOURHOOD, PARK_NAME, WATER_NAME, SEA_NAME = 50, 51, 52, 53, 54, 55, 56, 57

GREEN_KINDS = {
    'park', 'garden', 'grass', 'wood', 'forest', 'cemetery', 'golf_course', 'playground', 'pitch', 'recreation_ground',
    'meadow', 'scrub', 'wetland', 'dog_park', 'grassland', 'allotments', 'village_green', 'zoo',
}  # fmt: skip
LARGE_GREEN_KINDS = {'park', 'wood', 'forest', 'cemetery', 'golf_course', 'recreation_ground', 'zoo'}
TINT_KINDS = {'industrial', 'railway', 'hospital', 'school', 'university', 'college', 'aerodrome', 'military'}
PARK_NAME_KINDS = {'park', 'garden', 'forest', 'cemetery', 'nature_reserve', 'zoo', 'golf_course', 'wood', 'national_park', 'recreation_ground'}
SIDE_TRACKS = {'siding', 'yard', 'spur', 'crossover'}
# What the archive calls the large districts of a city in its "kind_detail"; its "quarter" is a part of one of them.
LARGE_DISTRICTS = {'suburb', 'borough'}
# Two districts of one name less than this many metres apart are one place, which gets its name once. Further apart
# they are two places that happen to share a name, as the Upton in the east of London and the one in its south-east.
SAME_PLACE = 2000

"""
The levels of detail kept around every demo city, from the coarsest to the
finest. In the files they are numbered 1, 2 and 3; 0 is the whole Earth.

  tile_zoom   which zoom of the archive is read
  half_km     the box reaches this far from the centre, east-west and north-south
  unit_bits   coordinates are whole numbers of 1 / 2^unit_bits of the width of the world
  tolerance   how far, in metres, a simplified line may stray from the real one
  min_area    polygons smaller than this many square metres are left out
  shortest    unnamed bits of road shorter than this many metres are left out
  green       which kinds of land count as green
  roads       which roads are kept, by their kind in the archive, and what each is drawn as
  named       whether streets keep their names
  place_zoom  names of places, parks and waters are kept if the archive shows them by this zoom
  district_zoom  if given, the large districts of the city are read from this zoom of the archive (see city_patch)
"""
LEVELS = [
    {
        'name': 'region', 'tile_zoom': 8, 'half_km': (160, 110), 'unit_bits': 20,
        'tolerance': {'roads': 150, 'water': 150, 'border': 150},
        'min_area': {'water': 1_000_000, 'hole': 600_000},
        'shortest': 2500,
        'green': set(),
        'roads': {'motorway': MOTORWAY, 'trunk': MAIN},
        'named': False,
        'place_zoom': 9,
    },
    {
        'name': 'area', 'tile_zoom': 11, 'half_km': (20, 15), 'unit_bits': 23,
        'tolerance': {'roads': 16, 'rail': 20, 'water': 14, 'green': 30, 'waterway': 60, 'border': 20},
        'min_area': {'water': 20_000, 'green': 150_000, 'hole': 60_000},
        'shortest': 150,
        'green': LARGE_GREEN_KINDS,
        'roads': {'motorway': MOTORWAY, 'trunk': MAIN, 'primary': MAIN, 'secondary': STREET, 'rail': RAIL},
        'named': False,
        'place_zoom': 12,
        'district_zoom': 12,
    },
    {
        'name': 'streets', 'tile_zoom': 14, 'half_km': (4.5, 4.5), 'unit_bits': 25,
        'tolerance': {'roads': 3.2, 'rail': 4, 'water': 3, 'green': 4.5, 'tint': 6, 'plaza': 3, 'pier': 2.5, 'waterway': 12},
        'min_area': {'water': 350, 'green': 900, 'tint': 6_000, 'plaza': 600, 'pier': 150, 'hole': 500},
        'shortest': 12,
        'green': GREEN_KINDS,
        'roads': {
            'motorway': MOTORWAY, 'motorway_link': RAMP, 'trunk': MAIN, 'primary': MAIN,
            'secondary': STREET, 'tertiary': STREET, 'trunk_link': STREET, 'primary_link': STREET,
            'secondary_link': MINOR, 'tertiary_link': MINOR, 'residential': MINOR, 'unclassified': MINOR, 'living_street': MINOR,
            'pedestrian': PEDESTRIAN, 'rail': RAIL,
        },
        'named': True,
        'place_zoom': 15,
    },
]  # fmt: skip

# A street shorter than this many metres loses its name: there is no zoom at which the name would fit along it.
SHORTEST_NAMED = 45

# The whole Earth, read at zoom 4: 256 tiles. (The names of countries are also looked up one zoom further in: 1024 more.)
# `large_country` is the archive's own measure of how many people live in a country: 13 and up are the countries of several million.
WORLD = {'tile_zoom': 4, 'unit_bits': 15, 'tolerance_units': 5, 'min_area_units': 6, 'city_zoom': 5, 'large_country': 13}


def mercator(lng, lat):
    """A place on Earth as fractions of the width and height of the square world map."""
    x = (lng + 180) / 360
    y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2
    return x, y


class Archive:
    """Reads single tiles out of the archive with HTTP range requests, one at a time, and keeps every answer."""

    def __init__(self, cache):
        self.ranges = os.path.join(cache, 'ranges')
        self.tiles = os.path.join(cache, 'tiles')
        os.makedirs(self.ranges, exist_ok=True)
        os.makedirs(self.tiles, exist_ok=True)
        self.requests = 0
        self.reader = Reader(self.read)

    def read(self, offset, length):
        path = os.path.join(self.ranges, f'{offset}-{length}.bin')
        if os.path.exists(path):
            with open(path, 'rb') as f:
                return f.read()
        request = urllib.request.Request(ARCHIVE, headers={'Range': f'bytes={offset}-{offset + length - 1}', 'User-Agent': USER_AGENT})
        for attempt in range(4):
            try:
                with urllib.request.urlopen(request, timeout=90) as response:
                    data = response.read()
                break
            except OSError:
                if attempt == 3:
                    raise
                time.sleep(3 * (attempt + 1))
        self.requests += 1
        time.sleep(0.05)
        with open(path, 'wb') as f:
            f.write(data)
        return data

    def data_date(self):
        """The day the OpenStreetMap data in the archive is from, as the archive itself says, or None."""
        stamp = self.reader.metadata().get('planetiler:osm:osmosisreplicationtime')
        return str(stamp)[:10] if stamp else None

    def tile(self, z, x, y):
        """The layers of one tile, each a list of (properties, geometry in units of this tile)."""
        path = os.path.join(self.tiles, f'{z}-{x}-{y}.mvt')
        if os.path.exists(path):
            with open(path, 'rb') as f:
                raw = f.read()
        else:
            raw = self.reader.get(z, x, y) or b''
            if raw[:2] == b'\x1f\x8b':
                raw = gzip.decompress(raw)
            with open(path, 'wb') as f:
                f.write(raw)
        return mapbox_vector_tile.decode(raw, default_options={'y_coord_down': True}) if raw else {}


def only(geometry, kinds):
    """The parts of a geometry that are of the wanted kinds ('Polygon' or 'LineString'), as a flat list."""
    if geometry is None or geometry.is_empty:
        return []
    if geometry.geom_type in kinds:
        return [geometry]
    if hasattr(geometry, 'geoms'):
        return [part for g in geometry.geoms for part in only(g, kinds)]
    return []


def gather(archive, zoom, west, north, east, south, layers):
    """
    Everything in the wanted layers inside a box, cut to the box. The box and
    the result are in units of 1 / (2^zoom * EXTENT) of the world.
    """
    found = {layer: [] for layer in layers}
    area = box(west, north, east, south)
    whole_tile = box(0, 0, EXTENT, EXTENT)
    for tx in range(int(west // EXTENT), int(math.ceil(east / EXTENT))):
        for ty in range(int(north // EXTENT), int(math.ceil(south / EXTENT))):
            tile = archive.tile(zoom, tx % (2**zoom), ty)
            inside = tx * EXTENT >= west and ty * EXTENT >= north and (tx + 1) * EXTENT <= east and (ty + 1) * EXTENT <= south
            for layer in layers:
                for feature in tile.get(layer, {}).get('features', []):
                    geometry = shape(feature['geometry'])
                    if geometry.is_empty:
                        continue
                    flat = feature['geometry']['type'].replace('Multi', '')
                    # Tiles overlap their neighbours a little; cut that off so nothing is there twice.
                    if flat == 'Point':
                        if not (0 <= geometry.x < EXTENT and 0 <= geometry.y < EXTENT):
                            continue
                    elif flat == 'Polygon':
                        if not geometry.is_valid:
                            geometry = shapely.make_valid(geometry)
                        geometry = geometry.intersection(whole_tile)
                    else:
                        geometry = shapely.clip_by_rect(geometry, 0, 0, EXTENT, EXTENT)
                    geometry = affinity.translate(geometry, tx * EXTENT, ty * EXTENT)
                    if not inside:
                        if flat == 'Point':
                            if not area.contains(geometry):
                                continue
                        elif flat == 'Polygon':
                            geometry = geometry.intersection(area)
                        else:
                            geometry = shapely.clip_by_rect(geometry, west, north, east, south)
                    for part in only(geometry, {flat}):
                        found[layer].append((feature['properties'], part))
    return found


def merged_area(features, wanted, tolerance, min_area, min_hole):
    """All polygons of the wanted kinds as one shape: joined across tiles, simplified, without specks and pinholes."""
    parts = [g for properties, g in features if g.geom_type == 'Polygon' and wanted(properties)]
    if not parts:
        return []
    joined = shapely.union_all(parts)
    # A hair's breadth of growing and shrinking closes the slits that rounding leaves between neighbouring tiles.
    joined = joined.buffer(0.6).buffer(-0.6)
    joined = joined.simplify(tolerance, preserve_topology=True)
    result = []
    for polygon in only(joined, {'Polygon'}):
        if polygon.area < min_area:
            continue
        holes = [ring for ring in polygon.interiors if Polygon(ring).area >= min_hole]
        result.append(orient(Polygon(polygon.exterior, holes), -1))
    return result


def road_class(properties, kept):
    """Which kind of line a road or railway of the archive is drawn as, or None to leave it out."""
    kind, detail = properties.get('kind'), properties.get('kind_detail')
    tunnel = TUNNEL if properties.get('is_tunnel') else 0
    if kind == 'rail':
        if tunnel or detail not in ('rail', 'light_rail', 'subway', 'narrow_gauge', 'monorail') or properties.get('service') in SIDE_TRACKS:
            return None
        return kept.get('rail')
    if kind == 'path' and (detail != 'pedestrian' or tunnel):
        return None
    line_class = kept.get(detail)
    return None if line_class is None else line_class + tunnel


def joined_lines(lines, snap):
    """
    Pieces of line put back together where exactly two of them meet end to end.
    Tiles cut every street at their edges, and the two halves of a cut end a
    fraction of a unit apart, so ends closer than `snap` count as one point.
    """
    nodes = {}

    def node(point):
        cx, cy = round(point[0] / snap), round(point[1] / snap)
        for dx in (0, -1, 1):
            for dy in (0, -1, 1):
                at = nodes.get((cx + dx, cy + dy))
                if at is not None and abs(at[0] - point[0]) <= snap and abs(at[1] - point[1]) <= snap:
                    return at
        nodes[(cx, cy)] = point
        return point

    snapped = []
    for line in lines:
        coords = list(line.coords)
        if len(coords) < 2:
            continue
        coords[0], coords[-1] = node(coords[0]), node(coords[-1])
        if len(coords) == 2 and coords[0] == coords[1]:
            continue
        snapped.append(LineString(coords))
    if not snapped:
        return []
    return only(shapely.line_merge(MultiLineString(snapped)), {'LineString'})


def simplified_lines(groups, tolerance, snap, shortest):
    """groups: {(class, name): [lines]} -> [(class, name, [(x, y), ...])], joined up and simplified."""
    result = []
    for (line_class, name), lines in groups.items():
        for line in joined_lines(lines, snap):
            line = line.simplify(tolerance, preserve_topology=False)
            # A stub shorter than a street is wide adds nothing to the picture.
            if line.length >= shortest or name:
                result.append((line_class, name, list(line.coords)))
    return result


class Writer:
    """Collects one file. Whole numbers are written with a variable number of bytes, small ones in one."""

    def __init__(self):
        self.out = bytearray()

    def byte(self, value):
        self.out.append(value)

    def number(self, value):
        assert value >= 0
        while value >= 0x80:
            self.out.append((value & 0x7F) | 0x80)
            value >>= 7
        self.out.append(value)

    def signed(self, value):
        self.number((value << 1) ^ (value >> 63))

    def text(self, value):
        raw = value.encode('utf-8')
        self.number(len(raw))
        self.out += raw


def interleave(x, y):
    """A number that is close for points that are close: the bits of x and y alternating."""
    code = 0
    for bit in range(26):
        code |= ((x >> bit) & 1) << (2 * bit) | ((y >> bit) & 1) << (2 * bit + 1)
    return code


class Patch:
    """One rectangle of the map at one level of detail: its polygons, lines and names, in whole units from its corner."""

    def __init__(self, level, unit_bits, west, north, east, south, source_bits):
        # The box in units of the output; `scale` turns units of the archive into those.
        self.level = level
        self.unit_bits = unit_bits
        self.scale = 2.0 ** (unit_bits - source_bits)
        self.x0 = math.floor(west * self.scale)
        self.y0 = math.floor(north * self.scale)
        self.width = math.ceil(east * self.scale) - self.x0
        self.height = math.ceil(south * self.scale) - self.y0
        self.names = []
        self.name_index = {}
        self.polygons = {}
        self.lines = {}
        self.points = {}
        self.counts = {}

    def name(self, text):
        if not text:
            return 0
        if text not in self.name_index:
            self.names.append(text)
            self.name_index[text] = len(self.names)
        return self.name_index[text]

    def whole(self, coords):
        """Coordinates of the archive as whole output units from the corner, without repeats."""
        points = []
        for x, y in coords:
            point = (round(x * self.scale) - self.x0, round(y * self.scale) - self.y0)
            if not points or points[-1] != point:
                points.append(point)
        return points

    def add_polygon(self, layer, polygon):
        rings = []
        for ring in [polygon.exterior, *polygon.interiors]:
            points = self.whole(ring.coords)
            if len(points) > 1 and points[0] == points[-1]:
                points.pop()
            if len(points) >= 3:
                rings.append(points)
            elif not rings:
                return
        self.polygons.setdefault(layer, []).append(rings)

    def add_line(self, layer, name, coords):
        points = self.whole(coords)
        if len(points) >= 2:
            self.lines.setdefault(layer, []).append((self.name(name), points))

    def add_point(self, layer, name, x, y, min_zoom, rank):
        point = self.whole([(x, y)])[0]
        self.points.setdefault(layer, []).append((self.name(name), point, max(0, min(255, int(min_zoom))), max(0, min(255, int(rank)))))

    def write(self, w):
        w.byte(self.level)
        w.number(self.unit_bits)
        for value in (self.x0, self.y0, self.width, self.height):
            w.number(value)
        w.number(len(self.names))
        for text in self.names:
            w.text(text)
        w.number(len(self.polygons) + len(self.lines) + len(self.points))
        for layer, polygons in sorted(self.polygons.items()):
            start = len(w.out)
            polygons.sort(key=lambda rings: interleave(*rings[0][0]))
            w.byte(layer)
            w.number(len(polygons))
            last = (0, 0)
            for rings in polygons:
                w.number(len(rings))
                for ring in rings:
                    w.number(len(ring))
                    for point in ring:
                        w.signed(point[0] - last[0])
                        w.signed(point[1] - last[1])
                        last = point
            self.counts[layer] = (len(polygons), sum(len(ring) for rings in polygons for ring in rings), len(w.out) - start)
        for layer, lines in sorted(self.lines.items()):
            start = len(w.out)
            lines.sort(key=lambda line: interleave(*line[1][0]))
            w.byte(layer)
            w.number(len(lines))
            last = (0, 0)
            for name, points in lines:
                w.number(name)
                w.number(len(points))
                for point in points:
                    w.signed(point[0] - last[0])
                    w.signed(point[1] - last[1])
                    last = point
            self.counts[layer] = (len(lines), sum(len(points) for _, points in lines), len(w.out) - start)
        for layer, points in sorted(self.points.items()):
            start = len(w.out)
            points.sort(key=lambda entry: interleave(*entry[1]))
            w.byte(layer)
            w.number(len(points))
            last = (0, 0)
            for name, point, min_zoom, rank in points:
                w.number(name)
                w.byte(min_zoom)
                w.byte(rank)
                w.signed(point[0] - last[0])
                w.signed(point[1] - last[1])
                last = point
            self.counts[layer] = (len(points), len(points), len(w.out) - start)


def city_patch(archive, level_number, level, lat, lng):
    """One level of detail around a city centre."""
    zoom = level['tile_zoom']
    source_bits = zoom + 12
    per_unit = EARTH * math.cos(math.radians(lat)) / 2**source_bits  # metres on the ground per unit of the archive
    cx, cy = mercator(lng, lat)
    cx, cy = cx * 2**source_bits, cy * 2**source_bits
    half_x, half_y = (km * 1000 / per_unit for km in level['half_km'])
    west, north, east, south = cx - half_x, cy - half_y, cx + half_x, cy + half_y
    found = gather(archive, zoom, west, north, east, south, ['water', 'landuse', 'roads', 'places', 'pois', 'boundaries'])
    patch = Patch(level_number, level['unit_bits'], west, north, east, south, source_bits)
    tolerance = {key: metres / per_unit for key, metres in level['tolerance'].items()}
    min_area = {key: square_metres / per_unit**2 for key, square_metres in level['min_area'].items()}

    def areas(layer, source, wanted, key):
        if key not in tolerance:
            return
        for polygon in merged_area(found[source], wanted, tolerance[key], min_area[key], min_area['hole']):
            patch.add_polygon(layer, polygon)

    areas(WATER, 'water', lambda p: p.get('kind') not in ('fountain', 'swimming_pool'), 'water')
    areas(GREEN, 'landuse', lambda p: p.get('kind') in level['green'], 'green')
    areas(TINT, 'landuse', lambda p: p.get('kind') in TINT_KINDS, 'tint')
    areas(PLAZA, 'landuse', lambda p: p.get('kind') == 'pedestrian', 'plaza')
    areas(PIER, 'landuse', lambda p: p.get('kind') == 'pier', 'pier')

    groups = {}
    for properties, line in found['roads']:
        line_class = road_class(properties, level['roads'])
        if line_class is None:
            continue
        # Ramps, railways and tunnels are not labelled; leaving their names out lets more pieces join up.
        named = level['named'] and line_class not in (RAMP, RAIL) and not line_class & TUNNEL
        groups.setdefault((line_class, properties.get('name') if named else None), []).append(line)
    rails = {key: lines for key, lines in groups.items() if key[0] == RAIL}
    roads = {key: lines for key, lines in groups.items() if key[0] != RAIL}
    for line_class, name, coords in simplified_lines(roads, tolerance['roads'], 2.0, level['shortest'] / per_unit):
        if name and LineString(coords).length * per_unit < SHORTEST_NAMED:
            name = None
        patch.add_line(line_class, name, coords)
    for line_class, name, coords in simplified_lines(rails, tolerance.get('rail', 0), 2.0, max(40, level['shortest']) / per_unit):
        patch.add_line(line_class, name, coords)

    # Country borders, where the level is wide enough to reach one.
    borders = {}
    for properties, line in found['boundaries']:
        if 'border' in tolerance and properties.get('kind') == 'country':
            borders.setdefault((DISPUTED if properties.get('disputed') else BORDER, None), []).append(line)
    for line_class, name, coords in simplified_lines(borders, tolerance.get('border', 0), 2.0, level['shortest'] / per_unit):
        patch.add_line(line_class, name, coords)

    # Rivers and canals as lines carry the names that are written along the water; the lines themselves are not drawn.
    waterways = {}
    for properties, line in found['water']:
        if 'waterway' in tolerance and line.geom_type == 'LineString' and properties.get('name') and properties.get('kind') in ('river', 'canal'):
            # A river that runs in a pipe under the streets (a negative "layer") has no water to write its name on.
            if int(properties.get('layer') or 0) >= 0:
                waterways.setdefault((WATERWAY, properties['name']), []).append(line)
    for line_class, name, coords in simplified_lines(waterways, tolerance.get('waterway', 0), 2.0, 0):
        if LineString(coords).length * per_unit >= 400:
            patch.add_line(line_class, name, coords)

    seen = set()
    districts = {}

    def new_district(name, x, y):
        """Whether no district of this name has been put on the map close by yet. If so, this one is remembered."""
        if any(math.hypot(x - other_x, y - other_y) * per_unit < SAME_PLACE for other_x, other_y in districts.get(name, [])):
            return False
        districts.setdefault(name, []).append((x, y))
        return True

    if level.get('district_zoom'):
        # The tiles this level is read from do not have the large districts yet: the archive brings them in one zoom
        # later. Without them the wider area of Berlin would name its quarters but not Kreuzberg or Neukölln. Here
        # they are shown as early as the other names of this level.
        closer = 2 ** (level['district_zoom'] - zoom)
        found_closer = gather(archive, level['district_zoom'], west * closer, north * closer, east * closer, south * closer, ['places'])
        for properties, point in found_closer['places']:
            name = properties.get('name')
            if name and properties.get('kind_detail') in LARGE_DISTRICTS and new_district(name, point.x / closer, point.y / closer):
                patch.add_point(DISTRICT, name, point.x / closer, point.y / closer, min(properties.get('min_zoom', 99), level['place_zoom']), 0)
    # The large districts take their turn first, so that one of them keeps its name where a quarter inside it is called the same.
    for properties, point in sorted(found['places'], key=lambda place: place[0].get('kind_detail') not in LARGE_DISTRICTS):
        name, kind, detail = properties.get('name'), properties.get('kind'), properties.get('kind_detail')
        min_zoom = properties.get('min_zoom', 99)
        is_district = kind == 'macrohood' or detail in LARGE_DISTRICTS or detail == 'quarter'
        if not name or min_zoom > level['place_zoom'] or (not is_district and (name, kind) in seen):
            continue
        if kind == 'locality':
            # The archive shows the big cities from far away; "locality" and "hamlet" are named spots rather than places people live in.
            ranks = {'city': 0, 'town': 1, 'village': 2}
            if detail not in ranks:
                continue
            layer, rank = (CITY, min_zoom) if detail == 'city' and min_zoom <= 6 else (TOWN, ranks[detail])
        elif is_district:
            # The districts everybody knows (Kreuzberg, Islington, Manhattan) come before the quarters inside them,
            # although the archive shows the quarters from further away.
            if not new_district(name, point.x, point.y):
                continue
            layer, rank = DISTRICT, 0 if detail in LARGE_DISTRICTS else 1
        elif kind == 'neighbourhood':
            layer, rank = NEIGHBOURHOOD, 0
        else:
            continue
        seen.add((name, kind))
        patch.add_point(layer, name, point.x, point.y, min_zoom, rank)
    for properties, point in found['pois']:
        name, min_zoom = properties.get('name'), properties.get('min_zoom', 99)
        if name and properties.get('kind') in PARK_NAME_KINDS and min_zoom <= level['place_zoom'] and (name, 'park') not in seen:
            seen.add((name, 'park'))
            patch.add_point(PARK_NAME, name, point.x, point.y, min_zoom, min_zoom)
    for properties, point in found['water']:
        name, min_zoom = properties.get('name'), properties.get('min_zoom', 99)
        # A name given as a point belongs to a lake, a bay or a strait. On a canal or a river it is a lock or a weir.
        if point.geom_type == 'Point' and name and min_zoom <= level['place_zoom'] and (name, 'water') not in seen and properties.get('kind') not in ('canal', 'river', 'stream'):
            seen.add((name, 'water'))
            patch.add_point(WATER_NAME, name, point.x, point.y, min_zoom, min_zoom)
    return patch


def home_city(archive, lat, lng):
    """
    The city a demo centre lies in, as the archive names it: the most important
    city within a few kilometres. Returns its name, its place in fractions of
    the world width, and the zoom from which the archive shows it.
    """
    zoom = 8
    scale = 2 ** (zoom + 12)
    per_unit = EARTH * math.cos(math.radians(lat)) / scale
    cx, cy = (value * scale for value in mercator(lng, lat))
    reach = 12_000 / per_unit
    found = gather(archive, zoom, cx - reach, cy - reach, cx + reach, cy + reach, ['places'])
    cities = [
        (properties.get('min_zoom', 99), -int(properties.get('population_rank') or 0), properties.get('name:en') or properties['name'], point)
        for properties, point in found['places']
        if properties.get('kind') == 'locality' and properties.get('kind_detail') == 'city' and properties.get('name')
    ]
    if not cities:
        return None
    min_zoom, minus_rank, name, point = min(cities, key=lambda city: city[:3])
    return name, point.x / scale, point.y / scale, min_zoom, -minus_rank


def world_patch(archive, homes=()):
    """
    Land, lakes, borders and the names of countries, seas and large cities, all
    around the Earth. `homes` are the cities of the demo: they are on the world
    map even if the archive's own world tiles leave them out, and their names
    get a place before any other (rank 0).
    """
    zoom = WORLD['tile_zoom']
    source_bits = zoom + 12
    size = 2**source_bits
    found = gather(archive, zoom, 0, 0, size, size, ['earth', 'water', 'boundaries', 'places'])
    patch = Patch(0, WORLD['unit_bits'], 0, 0, size, size, source_bits)
    tolerance, min_area = WORLD['tolerance_units'], WORLD['min_area_units']
    for polygon in merged_area(found['earth'], lambda p: True, tolerance, min_area, min_area * 4):
        patch.add_polygon(LAND, polygon)
    for polygon in merged_area(found['water'], lambda p: p.get('kind') == 'lake', tolerance, min_area * 2, min_area * 8):
        patch.add_polygon(WATER, polygon)

    borders = {}
    for properties, line in found['boundaries']:
        if properties.get('kind') == 'country':
            borders.setdefault((DISPUTED if properties.get('disputed') else BORDER, None), []).append(line)
    for line_class, _, coords in simplified_lines(borders, tolerance, 1.5, 0):
        # Long borders are cut into runs, so that a tile only has to look at the stretch that crosses it.
        for start in range(0, len(coords) - 1, 24):
            patch.add_line(line_class, None, coords[start : start + 25])

    def country_name(properties):
        # A remark in brackets after the name of a country is somebody's comment, not its name.
        return re.sub(r'\s*\(.*\)\s*$', '', properties.get('name:en') or properties.get('name') or '')

    seen = set()
    home_names = {home[0] for home in homes}
    shown_from = {}
    for properties, point in found['places']:
        kind, min_zoom = properties.get('kind'), properties.get('min_zoom', 99)
        name = country_name(properties) if kind == 'country' else properties.get('name:en') or properties.get('name')
        if not name or (kind, name) in seen:
            continue
        if kind == 'country':
            seen.add((kind, name))
            size_rank = int(properties.get('population_rank') or 0)
            shown_from.setdefault(size_rank, []).append(min_zoom)
            patch.add_point(COUNTRY, name, point.x, point.y, min_zoom, max(0, 16 - size_rank))
        elif kind == 'locality' and min_zoom <= WORLD['city_zoom']:
            seen.add((kind, name))
            # Capitals come before other cities of the same size.
            rank = 1 + max(0, 16 - int(properties.get('population_rank') or 0)) * 2 + (0 if properties.get('capital') == 'yes' else 1)
            patch.add_point(CITY, name, point.x, point.y, min_zoom, 0 if name in home_names else rank)
    for name, x, y, min_zoom, _ in homes:
        if ('locality', name) not in seen:
            seen.add(('locality', name))
            patch.add_point(CITY, name, x * size, y * size, min_zoom, 0)

    # The archive's world tiles leave out the names of some countries; they are in the tiles one zoom further in.
    # Most are small and say themselves from which zoom they are worth showing. But some of the largest countries
    # (India, Poland and South Africa when this was written) are marked there as if they were tiny: those are shown
    # from as far away as the other countries with as many people.
    closer = gather(archive, zoom + 1, 0, 0, size * 2, size * 2, ['places'])
    for properties, point in closer['places']:
        name = country_name(properties)
        if properties.get('kind') != 'country' or not name or ('country', name) in seen:
            continue
        seen.add(('country', name))
        size_rank, min_zoom = int(properties.get('population_rank') or 0), properties.get('min_zoom', 99)
        if min_zoom > zoom + 1 and size_rank >= WORLD['large_country'] and size_rank in shown_from:
            alike = sorted(shown_from[size_rank])
            min_zoom = alike[len(alike) // 2]
        patch.add_point(COUNTRY, name, point.x / 2, point.y / 2, min_zoom, max(0, 16 - size_rank))
        print(f'  {name}: taken from one zoom further in, shown from zoom {min_zoom}')
    for properties, point in found['water']:
        name = properties.get('name:en') or properties.get('name')
        if point.geom_type == 'Point' and name and (properties.get('kind'), name) not in seen:
            seen.add((properties.get('kind'), name))
            patch.add_point(SEA_NAME, name, point.x, point.y, properties.get('min_zoom', 3), 0 if properties.get('kind') == 'ocean' else 1)
    return patch


def write_file(name, patches):
    """Write one data file and say what went into it. Returns its size in bytes."""
    w = Writer()
    w.out += b'OTSM'
    w.byte(FORMAT_VERSION)
    w.number(len(patches))
    for patch in patches:
        patch.write(w)
    packed = gzip.compress(bytes(w.out), compresslevel=9, mtime=0)
    with open(os.path.join(OUT, name), 'wb') as f:
        f.write(packed)
    print(f'{name}: {len(w.out):,} bytes, {len(packed):,} packed')
    for patch in patches:
        print(f'  level {patch.level}: {patch.width} x {patch.height} units of 1/2^{patch.unit_bits}, {len(patch.names)} names ({sum(len(n.encode()) + 1 for n in patch.names):,} bytes)')
        for layer, (count, points, size) in sorted(patch.counts.items()):
            print(f'    layer {layer:3}: {count:6} features {points:7} points {size:8,} bytes')
    return len(packed)


def demo_cities():
    """The demo cities, read from the server's configuration so the two cannot drift apart."""
    with open(os.path.join(REPO, 'server', 'config.ts'), encoding='utf-8') as f:
        source = f.read()
    listed = re.search(r'const DEMO_CITIES[^=]*=\s*\[(.*?)\];', source, re.S)
    cities = re.findall(r"\{\s*id:\s*'([^']+)',\s*name:\s*'([^']+)',\s*lat:\s*(-?[\d.]+),\s*lng:\s*(-?[\d.]+)\s*\}", listed.group(1) if listed else '')
    if not cities:
        sys.exit('Could not read DEMO_CITIES from server/config.ts')
    return [(city_id, name, float(lat), float(lng)) for city_id, name, lat, lng in cities]


def main():
    parser = argparse.ArgumentParser(description='Build the data of the offline map.')
    parser.add_argument('--cache', required=True, help='folder that keeps every tile that was fetched')
    parser.add_argument('--only', help='build just this file, for example "world" or "berlin" (index.ts and SOURCES.md are then left alone)')
    args = parser.parse_args()
    os.makedirs(OUT, exist_ok=True)
    archive = Archive(args.cache)
    cities = demo_cities()
    total = 0
    areas = []

    if not args.only or args.only == 'world':
        homes = [home for home in (home_city(archive, lat, lng) for _, _, lat, lng in cities) if home]
        print('The cities of the demo, as the archive names them:', ', '.join(f'{home[0]} (from zoom {home[3]})' for home in homes))
        total += write_file('world.bin', [world_patch(archive, homes)])
    for city_id, name, lat, lng in cities:
        if args.only and args.only != city_id:
            continue
        patches = [city_patch(archive, number + 1, level, lat, lng) for number, level in enumerate(LEVELS)]
        total += write_file(f'{city_id}.bin', patches)
        areas.append((city_id, name, patches))
    print(f'{total:,} bytes in all; {archive.requests} requests made')
    if args.only:
        return

    def box_of(patch):
        size = 2.0**patch.unit_bits
        return ', '.join(repr(round(value / size, 9)) for value in (patch.x0, patch.y0, patch.x0 + patch.width, patch.y0 + patch.height))

    lines = [
        '// Written by scripts/build-offline-map.py. Do not edit by hand: run the script again instead.',
        '',
        "import world from './world.bin?url';",
        *[f"import {re.sub(r'-(.)', lambda m: m.group(1).upper(), city_id)} from './{city_id}.bin?url';" for city_id, _, _ in areas],
        '',
        '/** The whole Earth: land, lakes, borders and the names of countries, seas and large cities. */',
        "export const OFFLINE_WORLD = { id: 'world', url: world };",
        '',
        '/**',
        ' * The places with more than that. `boxes` are the areas the file covers, from',
        ' * the widest to the smallest: the region, the wider area of the city, and the',
        ' * box with every street. Each is [west, north, east, south] in fractions of',
        ' * the width of the square world map.',
        ' */',
        'export const OFFLINE_CITIES = [',
        *[f"  {{ id: '{city_id}', name: '{name}', url: {re.sub(r'-(.)', lambda m: m.group(1).upper(), city_id)}, boxes: [{', '.join('[' + box_of(patch) + ']' for patch in patches)}] }}," for city_id, name, patches in areas],
        '] as const;',
        '',
    ]  # fmt: skip
    with open(os.path.join(OUT, 'index.ts'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))

    today = datetime.date.today().isoformat()
    data_date = archive.data_date()
    extract = f'The OpenStreetMap data in the archive is from {data_date}; it was read on {today}.' if data_date else f'Read on {today}.'
    with open(os.path.join(OUT, 'SOURCES.md'), 'w', encoding='utf-8') as f:
        f.write(
            f"""# Where the offline map comes from

The files in this folder are the map the app draws by itself when real map
tiles cannot be loaded. They are written by `scripts/build-offline-map.py`;
do not edit them by hand.

| File | What is in it |
| --- | --- |
| `world.bin` | Land, large lakes, country borders and the names of countries, seas and the largest cities, for the whole Earth |
{''.join(f'| `{city_id}.bin` | {name}: coast, lakes and motorways of the region ({LEVELS[0]["half_km"][0] * 2} km across), water, green and main roads of the wider area ({LEVELS[1]["half_km"][0] * 2} km across), and every street in a box of {LEVELS[2]["half_km"][0] * 2:g} km by {LEVELS[2]["half_km"][1] * 2:g} km around the centre |' + chr(10) for city_id, name, _ in areas)}
## Sources

- **OpenStreetMap**: streets, railways, water, parks and names. © OpenStreetMap
  contributors, <https://www.openstreetmap.org/copyright>.
- **Natural Earth**: coastlines, lakes and borders of the world map at its
  smallest scales. Public domain, <https://www.naturalearthdata.com>.
- Both were read through the **Protomaps** basemap, a tiled copy of the whole
  OpenStreetMap planet (`v4.pmtiles` on Source Cooperative,
  <https://source.coop/protomaps/openstreetmap>, layers as documented in
  "Protomaps Basemap Layers", version 4).

{extract}

## Licence

The data from OpenStreetMap is available under the Open Database License,
<https://opendatacommons.org/licenses/odbl/1-0/>. The files here are a
selection of it, simplified and packed; anyone may use and share them under
the same licence, with the credit "© OpenStreetMap contributors". The map in
the app shows that credit, with a link, whenever this data is on screen.
"""
        )


if __name__ == '__main__':
    main()
