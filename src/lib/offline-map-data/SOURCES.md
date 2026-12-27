# Where the offline map comes from

The files in this folder are the map the app draws by itself when real map
tiles cannot be loaded. They are written by `scripts/build-offline-map.py`;
do not edit them by hand.

| File | What is in it |
| --- | --- |
| `world.bin` | Land, large lakes, country borders and the names of countries, seas and the largest cities, for the whole Earth |
| `new-york.bin` | New York: water, green and main roads for about 32 km around the centre, and every street for about 9 km around it |
| `zurich.bin` | Zürich: water, green and main roads for about 32 km around the centre, and every street for about 9 km around it |
| `berlin.bin` | Berlin: water, green and main roads for about 32 km around the centre, and every street for about 9 km around it |
| `london.bin` | London: water, green and main roads for about 32 km around the centre, and every street for about 9 km around it |

## Sources

- **OpenStreetMap**: streets, railways, water, parks and names. © OpenStreetMap
  contributors, <https://www.openstreetmap.org/copyright>.
- **Natural Earth**: coastlines, lakes and borders of the world map at its
  smallest scales. Public domain, <https://www.naturalearthdata.com>.
- Both were read through the **Protomaps** basemap, a tiled copy of the whole
  OpenStreetMap planet (`v4.pmtiles` on Source Cooperative,
  <https://source.coop/protomaps/openstreetmap>, layers as documented in
  "Protomaps Basemap Layers", version 4).

Read on 2026-12-27.

## Licence

The data from OpenStreetMap is available under the Open Database License,
<https://opendatacommons.org/licenses/odbl/1-0/>. The files here are a
selection of it, simplified and packed; anyone may use and share them under
the same licence, with the credit "© OpenStreetMap contributors". The map in
the app shows that credit, with a link, whenever this data is on screen.
