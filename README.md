# akkedis.github.io

## Route planner (`planner.html`)

A separate page for planning hiking and mountain routes; `index.html` is unchanged.

- Click to extend a line: **Route** (follows OpenStreetMap paths via BRouter), **Straight** (off-path), or **Off**. Hold Shift to use the other one for a single click.
- Edit at any time: drag points, drag the small midpoint dots or click the line to add a point, right-click a point to delete it. Ctrl+drag a box to select several points (Ctrl+Shift+drag adds to the selection; Shift+drag is box zoom), then move, delete, straighten or re-route them together.
- Elevation profile with distance, total ascent and descent, high and low points, gradient colours and a Naismith time estimate. Drag across the profile to select a section, then straighten or re-route it.
- Heights come from SRTM (about 30 m) everywhere, refined with the City of Cape Town's 2025 LiDAR (2 m) inside the metro.
- Imagery: City of Cape Town aerials (1926 to 2026), CD:NGI mosaics (Western Cape 2021 at 25 cm, other provinces 2021 to 2024), Esri (latest, plus the Wayback archive by date), Google and Bing. When a provider runs out of detail the last real imagery is enlarged instead of showing a placeholder. A tool shows when the imagery at a spot was captured.
- Strava global heatmap as a reference overlay (detailed if you are logged in to Strava in the same browser, otherwise the public low-detail version).
- Your own maps: Auto from grid finds a map's printed coordinate grid (UTM, Lo or latitude/longitude) and uses hundreds of crossings as control points; corrections for flat scans, photos taken at an angle (perspective) and warped paper (rubber sheet), each with a check error; save a corrected map as a GeoTIFF that opens in the planner and in GIS/map apps. GeoTIFFs (e.g. Slingsby digital maps) and images with world files line up automatically; plain scans are placed with control points. Maps stay in the browser and are never uploaded.
- Optional routing along `access=private` paths (e.g. club huts), using the relaxed BRouter profiles in `planner/profiles/`.
- Profile panel: compare lines by effort km (km + ascent/100 m + steep descent/150 m), by location or by distance; walked time vs estimate for recorded tracks; a Speed vs slope view of recorded tracks with the time model as a curve; calibrate the time estimate from recorded tracks.
- Right-click menu: measure distance (also the M key), route or draw to the spot, start a new line there, copy coordinates, imagery dates, open the spot in Google Maps or OpenStreetMap. Right-click a point for point options.
- Lines: several routes and tracks at once, like layers. Tick which ones to show, click Edit on the one to work on (each keeps its own undo history), give each a colour, overlay their elevation profiles, duplicate a line to try a variant. Recorded tracks show their date and duration.
- Import GPX, KML and GeoJSON (several files at once); export any line as GPX. Files can be dropped anywhere on the page: tracks become lines, map images (with their side files) go to My scanned maps.
