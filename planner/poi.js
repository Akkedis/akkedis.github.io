/* Points of interest from OpenStreetMap (Overpass): water, huts and shelters, campsites, peaks and saddles, viewpoints,
   caves, waterfalls, parking and trailheads, guideposts, gates. Loaded for the visible area from zoom 12, cached per tile. */
(function () {
  'use strict';
  var P = window.Planner; if (!P || !P.overpass) return;
  var map = P.map, U = P.util, esc = U.escapeXml, saved = P.saved;

  var CATS = {
    water:  { label: 'Water (springs, taps)', icon: '💧', color: '#0277bd', on: true,
              q: ['node["natural"="spring"]', 'node["amenity"="drinking_water"]', 'node["amenity"="water_point"]', 'node["man_made"="water_tap"]', 'node["man_made"="water_well"]'] },
    hut:    { label: 'Huts & shelters', icon: '🏠', color: '#6d4c41', on: true,
              q: ['nwr["tourism"="alpine_hut"]', 'nwr["tourism"="wilderness_hut"]', 'nwr["amenity"="shelter"]'] },
    camp:   { label: 'Campsites', icon: '⛺', color: '#2e7d32', on: true, q: ['nwr["tourism"="camp_site"]'] },
    peak:   { label: 'Peaks & saddles', icon: '▲', color: '#4e342e', on: true, q: ['node["natural"="peak"]', 'node["natural"="saddle"]', 'node["mountain_pass"="yes"]'] },
    view:   { label: 'Viewpoints', icon: '👁', color: '#6a1b9a', on: true, q: ['node["tourism"="viewpoint"]'] },
    cave:   { label: 'Caves', icon: '🕳', color: '#37474f', on: true, q: ['node["natural"="cave_entrance"]'] },
    fall:   { label: 'Waterfalls', icon: '〰', color: '#0288d1', on: true, q: ['node["waterway"="waterfall"]'] },
    park:   { label: 'Parking & trailheads', icon: 'P', color: '#1565c0', on: true, q: ['nwr["amenity"="parking"]["access"!="private"]', 'node["highway"="trailhead"]'] },
    guide:  { label: 'Signposts', icon: '➤', color: '#ef6c00', on: false, q: ['node["information"="guidepost"]', 'node["tourism"="information"]["information"="board"]'] },
    gate:   { label: 'Gates & stiles', icon: '⊓', color: '#757575', on: false, q: ['node["barrier"~"^(gate|stile|kissing_gate|turnstile)$"]'] }
  };
  if (!saved.poi) saved.poi = { on: false, cats: {} };
  Object.keys(CATS).forEach(function (k) { if (saved.poi.cats[k] === undefined) saved.poi.cats[k] = CATS[k].on; });

  function catOf(t) {
    if (t.natural === 'spring' || t.amenity === 'drinking_water' || t.amenity === 'water_point' || t.man_made === 'water_tap' || t.man_made === 'water_well') return 'water';
    if (t.tourism === 'alpine_hut' || t.tourism === 'wilderness_hut' || t.amenity === 'shelter') return 'hut';
    if (t.tourism === 'camp_site') return 'camp';
    if (t.natural === 'peak' || t.natural === 'saddle' || t.mountain_pass === 'yes') return 'peak';
    if (t.tourism === 'viewpoint') return 'view';
    if (t.natural === 'cave_entrance') return 'cave';
    if (t.waterway === 'waterfall') return 'fall';
    if (t.amenity === 'parking' || t.highway === 'trailhead') return 'park';
    if (t.information === 'guidepost' || t.tourism === 'information') return 'guide';
    if (t.barrier) return 'gate';
    return null;
  }
  function kindLabel(t) {
    return t.natural === 'spring' ? 'Spring' : t.amenity === 'drinking_water' ? 'Drinking water' : t.amenity === 'water_point' ? 'Water point' :
      t.man_made === 'water_tap' ? 'Tap' : t.man_made === 'water_well' ? 'Well' : t.tourism === 'alpine_hut' ? 'Mountain hut' :
      t.tourism === 'wilderness_hut' ? 'Wilderness hut' : t.amenity === 'shelter' ? (t.shelter_type ? t.shelter_type.replace(/_/g, ' ') : 'Shelter') :
      t.tourism === 'camp_site' ? 'Campsite' : t.natural === 'peak' ? 'Peak' : t.natural === 'saddle' || t.mountain_pass === 'yes' ? 'Saddle / pass' :
      t.tourism === 'viewpoint' ? 'Viewpoint' : t.natural === 'cave_entrance' ? 'Cave' : t.waterway === 'waterfall' ? 'Waterfall' :
      t.amenity === 'parking' ? 'Parking' : t.highway === 'trailhead' ? 'Trailhead' : t.information === 'guidepost' ? 'Signpost' :
      t.tourism === 'information' ? 'Information board' : t.barrier ? t.barrier.replace(/_/g, ' ') : 'Place';
  }

  // ---------------- data: per z11 tile (~20 km), all categories in one query ----------------
  var TZ = 11, tiles = {}, items = {}, loading = 0;
  function tileBounds(x, y) {
    var n = Math.pow(2, TZ), lon0 = x / n * 360 - 180, lon1 = (x + 1) / n * 360 - 180;
    var lat = function (yy) { var r = Math.PI - 2 * Math.PI * yy / n; return 180 / Math.PI * Math.atan(0.5 * (Math.exp(r) - Math.exp(-r))); };
    return [lat(y + 1), lon0, lat(y), lon1];
  }
  function loadTile(x, y) {
    var key = x + '/' + y; if (tiles[key]) return tiles[key];
    var b = tileBounds(x, y).map(function (v) { return v.toFixed(5); }).join(',');
    var all = [];
    Object.keys(CATS).forEach(function (k) { CATS[k].q.forEach(function (q) { all.push(q + '(' + b + ');'); }); });
    loading++; status();
    tiles[key] = P.overpass('[out:json][timeout:40];(' + all.join('') + ');out center tags qt;', 45000).then(function (js) {
      (js.elements || []).forEach(function (el) {
        var t = el.tags || {}, c = catOf(t), lat = el.lat || (el.center && el.center.lat), lon = el.lon || (el.center && el.center.lon);
        if (!c || lat === undefined) return;
        items[el.type[0] + el.id] = { id: el.type[0] + el.id, osm: el.type + '/' + el.id, cat: c, lat: lat, lng: lon, t: t };
      });
    }).catch(function () { delete tiles[key]; }).then(function () { loading--; status(); draw(); });
    return tiles[key];
  }
  function refresh() {
    if (!saved.poi.on) return;
    if (map.getZoom() < 12) { status(); draw(); return; }
    var b = map.getBounds(), n = Math.pow(2, TZ);
    var x0 = Math.floor((b.getWest() + 180) / 360 * n), x1 = Math.floor((b.getEast() + 180) / 360 * n);
    var ty = function (lat) { var r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n); };
    var y0 = ty(b.getNorth()), y1 = ty(b.getSouth());
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 9) { status(); return; }
    for (var x = x0; x <= x1; x++) for (var y = y0; y <= y1; y++) loadTile(x, y);
    draw();
  }

  // ---------------- drawing ----------------
  var layer = L.layerGroup();
  function icon(it) {
    var c = CATS[it.cat], z = map.getZoom(), lab = '';
    if (it.cat === 'peak' && z >= 13 && it.t.name) lab = '<span class="poi-lab">' + esc(it.t.name) + (it.t.ele ? ' ' + Math.round(parseFloat(it.t.ele)) : '') + '</span>';
    else if ((it.cat === 'hut' || it.cat === 'camp' || it.cat === 'water') && z >= 15 && it.t.name) lab = '<span class="poi-lab">' + esc(it.t.name) + '</span>';
    var dry = it.cat === 'water' && /^(no|seasonal)$/.test(it.t.drinking_water === 'no' ? 'no' : it.t.seasonal === 'yes' || it.t.intermittent === 'yes' ? 'seasonal' : '');
    return L.divIcon({ className: 'poi poi-' + it.cat + (dry ? ' poi-dry' : ''), iconSize: [20, 20], iconAnchor: [10, 10],
      html: '<b style="background:' + c.color + '">' + c.icon + '</b>' + lab });
  }
  function draw() {
    layer.clearLayers();
    if (!saved.poi.on || map.getZoom() < 12) return;
    var b = map.getBounds().pad(0.1), n = 0;
    Object.keys(items).forEach(function (k) {
      var it = items[k];
      if (!saved.poi.cats[it.cat] || !b.contains([it.lat, it.lng]) || n > 1500) return;
      if (it.cat === 'park' && map.getZoom() < 14) return;     // parking only when zoomed in
      if (it.cat === 'gate' && map.getZoom() < 15) return;
      n++;
      L.marker([it.lat, it.lng], { icon: icon(it), keyboard: false, riseOnHover: true }).bindPopup(function () { return popup(it); }, { maxWidth: 300 })
        .on('popupopen', function (e) { wire(e.popup, it); }).addTo(layer);
    });
  }
  var DETAIL = { drinking_water: 'Drinkable', seasonal: 'Seasonal', intermittent: 'Intermittent', capacity: 'Sleeps', fee: 'Fee', reservation: 'Booking',
    operator: 'Run by', opening_hours: 'Open', access: 'Access', fireplace: 'Fireplace', toilets: 'Toilets', description: '', note: 'Note',
    shelter_type: 'Type', direction: 'Direction', backcountry: 'Backcountry', website: '', phone: 'Phone', wikipedia: '' };
  function popup(it) {
    var t = it.t, rows = '';
    Object.keys(DETAIL).forEach(function (k) {
      if (!t[k]) return;
      var v = esc(t[k]);
      if (k === 'website') v = '<a href="' + esc(t[k]) + '" target="_blank" rel="noopener">website</a>';
      else if (k === 'wikipedia') { var w = t[k].split(':'); v = '<a href="https://' + esc(w.length > 1 ? w[0] : 'en') + '.wikipedia.org/wiki/' + esc(encodeURIComponent(w.slice(-1)[0])) + '" target="_blank" rel="noopener">Wikipedia</a>'; }
      rows += '<div>' + (DETAIL[k] ? '<span class="hint">' + DETAIL[k] + ':</span> ' : '') + v + '</div>';
    });
    return '<div class="pop-place"><b>' + esc(t.name || kindLabel(t)) + '</b> <span class="hint">' + esc(kindLabel(t)) + (t.ele ? ' · ' + esc(t.ele) + ' m' : '') + '</span>' +
      rows + '<div class="pp-coord">' + it.lat.toFixed(5) + ', ' + it.lng.toFixed(5) + '</div>' +
      '<div class="btns"><button data-a="route">🧭 Route here</button>' + (P.addWaypoint ? '<button data-a="wpt">📍 Waypoint</button>' : '') +
      (P.weather ? '<button data-a="wx">☁ Weather</button>' : '') +
      '<a class="btn" href="https://www.openstreetmap.org/' + it.osm + '" target="_blank" rel="noopener">OSM</a></div></div>';
  }
  function wire(pop, it) {
    var el = pop.getElement(); if (!el) return;
    el.querySelectorAll('button[data-a]').forEach(function (b) {
      b.onclick = function () {
        var q = [it.lat, it.lng];
        if (b.dataset.a === 'route') P.routeTo(q);
        else if (b.dataset.a === 'wpt') P.addWaypoint(q, it.t.name || kindLabel(it.t), it.cat);
        else if (b.dataset.a === 'wx') P.weather(q, it.t.name || kindLabel(it.t), it.t.ele ? parseFloat(it.t.ele) : null);
        map.closePopup();
      };
    });
  }

  // ---------------- controls: a layer in the layer menu + category ticks in the sidebar ----------------
  P.layerControl.addOverlay(layer, 'Points of interest (OSM)');
  map.on('overlayadd', function (e) { if (e.layer === layer) { saved.poi.on = true; P.persist(); refresh(); renderPanel(); } });
  map.on('overlayremove', function (e) { if (e.layer === layer) { saved.poi.on = false; P.persist(); renderPanel(); } });
  map.on('moveend', function () { if (saved.poi.on) refresh(); });
  map.on('zoomend', function () { if (saved.poi.on) draw(); });

  var sec = document.createElement('section'); sec.id = 'sec-poi';
  sec.innerHTML = '<h3 title="Huts, water, peaks and more from OpenStreetMap. Click to fold.">Points of interest</h3>' +
    '<label class="row" style="justify-content:flex-start"><input type="checkbox" id="poi-on"> Show on the map <span id="poi-status" class="hint" style="margin:0"></span></label>' +
    '<div id="poi-cats" class="poi-cats"></div>';
  var after = U.$('lines-section'); after.parentNode.insertBefore(sec, after.nextSibling);
  if (P.wasFolded && P.wasFolded('sec-poi')) sec.classList.add('collapsed');
  function renderPanel() {
    U.$('poi-on').checked = saved.poi.on;
    var box = U.$('poi-cats'); box.innerHTML = '';
    Object.keys(CATS).forEach(function (k) {
      var c = CATS[k], lab = document.createElement('label');
      lab.innerHTML = '<input type="checkbox"' + (saved.poi.cats[k] ? ' checked' : '') + '> <b class="poi-sw" style="background:' + c.color + '">' + c.icon + '</b> ' + c.label;
      lab.querySelector('input').onchange = function () { saved.poi.cats[k] = this.checked; P.persist(); draw(); };
      box.appendChild(lab);
    });
  }
  function status() {
    var s = U.$('poi-status'); if (!s) return;
    s.textContent = !saved.poi.on ? '' : loading ? 'loading…' : map.getZoom() < 12 ? 'zoom in to see them' : '';
  }
  U.$('poi-on').onchange = function () { if (this.checked) layer.addTo(map); else map.removeLayer(layer); };
  renderPanel();
  if (saved.poi.on) { layer.addTo(map); }

  /** Points of interest close to a line (for the water/huts along the route list). */
  P.poisNear = function (pts, maxD, cats) {
    var out = [];
    Object.keys(items).forEach(function (k) {
      var it = items[k]; if (cats && cats.indexOf(it.cat) < 0) return;
      var best = Infinity;
      for (var i = 0; i < pts.length; i += 3) { var d = U.dist(pts[i], [it.lat, it.lng]); if (d < best) best = d; }
      if (best <= maxD) out.push({ it: it, d: best, label: it.t.name || kindLabel(it.t), kind: kindLabel(it.t) });
    });
    return out;
  };
  P.poi = { refresh: refresh, CATS: CATS, kindLabel: kindLabel, items: function () { return items; } };
})();
