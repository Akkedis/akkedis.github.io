/* Place search: names from OpenStreetMap (Nominatim), or any pasted coordinates (decimal, DMS, UTM, MGRS, map links).
   Search runs when you press Enter (Nominatim's usage policy does not allow search-as-you-type). */
(function () {
  'use strict';
  var P = window.Planner; if (!P) return;
  var map = P.map, U = P.util, esc = U.escapeXml;
  var resultLayer = L.layerGroup().addTo(map);

  var TYPE = {
    peak: '⛰ Peak', volcano: '⛰ Volcano', saddle: '⛰ Saddle', ridge: 'Ridge', cliff: 'Cliff', valley: 'Valley', gorge: 'Gorge', cave_entrance: 'Cave',
    spring: '💧 Spring', waterfall: 'Waterfall', water: 'Water', river: 'River', stream: 'Stream', wetland: 'Wetland', beach: 'Beach',
    alpine_hut: '🏠 Hut', wilderness_hut: '🏠 Hut', shelter: 'Shelter', camp_site: '⛺ Campsite', viewpoint: 'Viewpoint',
    city: 'City', town: 'Town', village: 'Village', hamlet: 'Hamlet', suburb: 'Suburb', farm: 'Farm', isolated_dwelling: 'Farm',
    nature_reserve: 'Nature reserve', national_park: 'National park', protected_area: 'Protected area', park: 'Park',
    parking: 'Parking', path: 'Path', footway: 'Path', track: 'Track', mountain_range: 'Mountains'
  };

  // a box at the top of the map, beside the zoom buttons
  var div = L.DomUtil.create('div', 'search-ctl leaflet-bar', map.getContainer());
  div.innerHTML = '<input id="search-in" type="search" placeholder="Search places or paste coordinates  ( / )" autocomplete="off" spellcheck="false" ' +
    'title="Place names from OpenStreetMap (press Enter), or coordinates: -33.96, 18.41 · 33°57′46″S 18°24′35″E · UTM 34H 260666 6238945 · MGRS 34H BH 60665 38945 · a Google Maps or OSM link">' +
    '<div id="search-res" class="search-res" hidden></div>';
  L.DomEvent.disableClickPropagation(div); L.DomEvent.disableScrollPropagation(div);
  div.addEventListener('contextmenu', function (e) { e.stopPropagation(); }, true);
  var input = document.getElementById('search-in'), box = document.getElementById('search-res');
  var results = [], hi = -1;

  function hide() { box.hidden = true; hi = -1; }
  function render() {
    box.innerHTML = '';
    if (!results.length) { box.hidden = true; return; }
    results.forEach(function (r, i) {
      var b = document.createElement('button');
      b.className = 'sr' + (i === hi ? ' hi' : '');
      b.innerHTML = '<b></b><span class="sr-t"></span><small></small>';
      b.querySelector('b').textContent = r.name;
      b.querySelector('.sr-t').textContent = r.type || '';
      b.querySelector('small').textContent = r.where || '';
      b.onmousedown = function (e) { e.preventDefault(); choose(r); };
      box.appendChild(b);
    });
    box.hidden = false;
  }
  function choose(r) {
    hide();
    input.blur();
    show(r);
  }
  /** Show a found place: a marker with name, height, coordinates and actions. */
  function show(r) {
    resultLayer.clearLayers();
    if (r.bbox && !r.isPoint) map.fitBounds(r.bbox, { maxZoom: 15 }); else map.setView([r.lat, r.lng], Math.max(map.getZoom(), 14));
    var m = L.marker([r.lat, r.lng], { icon: L.divIcon({ className: 'search-pin', html: '<span></span>', iconSize: [22, 30], iconAnchor: [11, 30], popupAnchor: [0, -28] }) }).addTo(resultLayer);
    var html = '<div class="pop-place"><b>' + esc(r.name) + '</b>' + (r.type ? ' <span class="hint">' + esc(r.type) + '</span>' : '') +
      (r.where ? '<div class="hint">' + esc(r.where) + '</div>' : '') +
      '<div class="pp-coord">' + r.lat.toFixed(5) + ', ' + r.lng.toFixed(5) + (window.Coords ? '<br>UTM ' + Coords.fmtUTM(r.lat, r.lng) : '') + '</div>' +
      '<div class="pp-ele">' + (r.ele ? 'Height (OSM): ' + esc(r.ele) + ' m' : '') + '</div>' +
      '<div class="btns"><button data-a="route">🧭 Route here</button><button data-a="new">➕ New line here</button>' +
      (P.addWaypoint ? '<button data-a="wpt">📍 Add as waypoint</button>' : '') + '<button data-a="clear">✕</button></div></div>';
    m.bindPopup(html, { maxWidth: 280 }).openPopup();
    m.on('popupopen', wire); wire();
    function wire() {
      var el = m.getPopup() && m.getPopup().getElement(); if (!el) return;
      P.elevation.load([[r.lat, r.lng]]).then(function () {
        var e = P.elevation.at(r.lat, r.lng), t = el.querySelector('.pp-ele');
        if (!isNaN(e) && t) t.textContent = (r.ele ? 'Height (OSM): ' + r.ele + ' m · ' : '') + 'terrain model: ' + Math.round(e) + ' m';
      });
      el.querySelectorAll('button[data-a]').forEach(function (b) {
        b.onclick = function () {
          var a = b.dataset.a, q = [r.lat, r.lng];
          if (a === 'route') P.routeTo(q);
          else if (a === 'new') P.newLine(r.name || 'Route', [q]);
          else if (a === 'wpt' && P.addWaypoint) P.addWaypoint(q, r.name, r.kind);
          if (a !== 'route') resultLayer.clearLayers();
          map.closePopup();
        };
      });
    }
  }
  function search(q) {
    q = q.trim(); if (!q) return;
    var c = window.Coords ? Coords.parse(q) : P.parseCoord(q);
    if (c) { results = []; hide(); show({ name: c[0].toFixed(5) + ', ' + c[1].toFixed(5), lat: c[0], lng: c[1], isPoint: true, type: 'Coordinates' }); return; }
    var b = map.getBounds().pad(1.5);
    var url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=10&extratags=1&addressdetails=1&accept-language=en&q=' + encodeURIComponent(q) +
      '&viewbox=' + [b.getWest(), b.getNorth(), b.getEast(), b.getSouth()].map(function (v) { return v.toFixed(3); }).join(',');
    box.innerHTML = '<div class="sr-msg">Searching…</div>'; box.hidden = false;
    fetch(url).then(function (r) { return r.json(); }).then(function (js) {
      var cen = map.getCenter();
      results = js.map(function (j) {
        var a = j.address || {}, where = [a.village || a.town || a.city || a.municipality || a.county, a.state, a.country].filter(Boolean).join(', ');
        var bb = j.boundingbox ? [[+j.boundingbox[0], +j.boundingbox[2]], [+j.boundingbox[1], +j.boundingbox[3]]] : null;
        return { name: j.name || j.display_name.split(',')[0], lat: +j.lat, lng: +j.lon, kind: j.type, type: TYPE[j.type] || j.type.replace(/_/g, ' '),
                 where: where, ele: j.extratags && j.extratags.ele, bbox: bb, isPoint: j.osm_type === 'node',
                 dist: cen.distanceTo([+j.lat, +j.lon]) };
      });
      // closer places first among similar matches (Nominatim already ranks by importance)
      // outdoor places (peaks, huts, springs, reserves...) before streets
      var OUT = /peak|volcano|saddle|ridge|cliff|valley|gorge|cave|spring|waterfall|hut|shelter|camp|viewpoint|reserve|park|protected|mountain|river|stream|water|farm|hamlet|village|town|city/;
      results.forEach(function (r, i) { r.rank = i + Math.min(6, Math.log10(1 + r.dist / 1000) * 2) - (OUT.test(r.kind || '') ? 6 : 0) + (/residential|house|road|street/.test(r.kind || '') ? 3 : 0); });
      results.sort(function (x, y) { return x.rank - y.rank; });
      hi = results.length ? 0 : -1;
      if (!results.length) { box.innerHTML = '<div class="sr-msg">Nothing found for “' + esc(q) + '”.</div>'; box.hidden = false; return; }
      render();
    }).catch(function () { box.innerHTML = '<div class="sr-msg">Search failed (offline?).</div>'; box.hidden = false; });
  }
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); if (hi >= 0 && results[hi] && !box.hidden) choose(results[hi]); else search(input.value); }
    else if (e.key === 'ArrowDown' && results.length) { e.preventDefault(); hi = (hi + 1) % results.length; render(); }
    else if (e.key === 'ArrowUp' && results.length) { e.preventDefault(); hi = (hi - 1 + results.length) % results.length; render(); }
    else if (e.key === 'Escape') { hide(); input.blur(); }
    e.stopPropagation();
  });
  input.addEventListener('input', function () { results = []; hide(); });
  input.addEventListener('blur', function () { setTimeout(hide, 150); });
  input.addEventListener('focus', function () { if (results.length) render(); });
  document.addEventListener('keydown', function (e) {
    var t = e.target.tagName;
    if (e.key === '/' && t !== 'INPUT' && t !== 'TEXTAREA' && t !== 'SELECT' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); input.focus(); input.select(); }
  });
  // pasting coordinates anywhere on the map (not in a text box) jumps there
  document.addEventListener('paste', function (e) {
    var t = e.target.tagName; if (t === 'INPUT' || t === 'TEXTAREA') return;
    var txt = (e.clipboardData || window.clipboardData).getData('text'), c = window.Coords && Coords.parse(txt);
    if (c) { e.preventDefault(); input.value = txt.trim(); search(txt); }
  });
  P.search = { show: show, run: search };
})();
