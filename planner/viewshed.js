/* Viewshed: what can be seen from a spot (terrain model, earth curvature and refraction), drawn on the map, and the named
   peaks that are visible from there with distance and bearing. Right-click the map: "What can I see from here?". */
(function () {
  'use strict';
  var P = window.Planner; if (!P || !P.elevation) return;
  var map = P.map, U = P.util, esc = U.escapeXml;
  var layer = L.layerGroup().addTo(map), current = null;
  var KX = function (lat) { return Math.cos(lat * Math.PI / 180) * 111320; }, KY = 110540;

  function compute(q, radius, eyeH) {
    var kx = KX(q[0]), dLat = radius * 1.05 / KY, dLng = radius * 1.05 / kx, pts = [];
    for (var la = q[0] - dLat; la <= q[0] + dLat + 0.015; la += 0.015) for (var ln = q[1] - dLng; ln <= q[1] + dLng + 0.015; ln += 0.015) pts.push([la, ln]);
    return P.elevation.load(pts).then(function () {
      var h0 = P.elevation.at(q[0], q[1]); if (isNaN(h0)) throw new Error('no terrain model here');
      var eye = h0 + eyeH, NR = 1440, step = radius > 15000 ? 45 : 30, NS = Math.ceil(radius * 1.42 / step) + 1;
      var maxA = new Float32Array(NR * NS);         // highest elevation angle (tan) seen before each step along each ray
      for (var r = 0; r < NR; r++) {
        var az = r / NR * 2 * Math.PI, sx = Math.sin(az) / kx, sy = Math.cos(az) / KY, best = -1e9;
        for (var s = 1; s < NS; s++) {
          maxA[r * NS + s] = best;
          var d = s * step, h = P.elevation.at(q[0] + sy * d, q[1] + sx * d);
          if (isNaN(h)) continue;
          var t = (h - eye - d * d / 14700000) / d;     // curvature with refraction
          if (t > best) best = t;
        }
      }
      var G = 520, cell = 2 * radius / G, canvas = document.createElement('canvas'); canvas.width = canvas.height = G;
      var ctx = canvas.getContext('2d'), img = ctx.createImageData(G, G), px = img.data, vis = 0, all = 0;
      for (var j = 0; j < G; j++) for (var i = 0; i < G; i++) {
        var x = (i + 0.5) * cell - radius, y = radius - (j + 0.5) * cell, d = Math.sqrt(x * x + y * y);
        if (d > radius || d < step) continue;
        all++;
        var la2 = q[0] + y / KY, ln2 = q[1] + x / kx, h = P.elevation.at(la2, ln2); if (isNaN(h)) continue;
        var az2 = Math.atan2(x, y); if (az2 < 0) az2 += 2 * Math.PI;
        var ri = Math.round(az2 / (2 * Math.PI) * NR) % NR, si = Math.min(NS - 1, Math.floor(d / step));
        var t2 = (h - eye - d * d / 14700000) / d;
        if (t2 >= maxA[ri * NS + si] - 0.0005) { var o = (j * G + i) * 4; px[o] = 255; px[o + 1] = 170; px[o + 2] = 0; px[o + 3] = 105; vis++; }
      }
      ctx.putImageData(img, 0, 0);
      var bounds = [[q[0] - radius / KY, q[1] - radius / kx], [q[0] + radius / KY, q[1] + radius / kx]];
      function canSee(t) {          // is target point t visible?
        var x = (t[1] - q[1]) * kx, y = (t[0] - q[0]) * KY, d = Math.sqrt(x * x + y * y);
        if (d > radius * 1.4 || d < step) return null;
        var h = P.elevation.at(t[0], t[1]); if (isNaN(h)) return null;
        var az3 = Math.atan2(x, y); if (az3 < 0) az3 += 2 * Math.PI;
        var ri = Math.round(az3 / (2 * Math.PI) * NR) % NR, si = Math.min(NS - 1, Math.floor(d / step));
        return { visible: (h - eye - d * d / 14700000) / d >= maxA[ri * NS + si] - 0.001, d: d, brg: az3 * 180 / Math.PI };
      }
      return { url: canvas.toDataURL(), bounds: bounds, share: all ? vis / all : 0, h0: h0, canSee: canSee };
    });
  }
  function show(q, radius) {
    radius = radius || 12000;
    layer.clearLayers();
    var m = L.marker(q, { icon: L.divIcon({ className: 'vs-eye', html: '👁', iconSize: [24, 24], iconAnchor: [12, 12] }) }).addTo(layer);
    m.bindPopup('<div class="pop-place"><b>Viewshed</b><div class="hint">Working out what can be seen…</div></div>').openPopup();
    current = { q: q, radius: radius };
    compute(q, radius, 1.7).then(function (res) {
      if (!current || current.q !== q) return;
      L.imageOverlay(res.url, res.bounds, { opacity: 1, interactive: false, className: 'vs-img' }).addTo(layer);
      L.circle(q, { radius: radius, color: '#e65100', weight: 1, fill: false, dashArray: '4 4', interactive: false }).addTo(layer);
      var html = '<div class="pop-place"><b>Viewshed</b> <span class="hint">from ' + Math.round(res.h0) + ' m, eyes 1.7 m up</span>' +
        '<div>Visible: <b>' + Math.round(res.share * 100) + '%</b> of the area within ' + (radius / 1000) + ' km (orange)</div>' +
        '<div class="btns">' + [5000, 12000, 25000].map(function (r) { return '<button data-r="' + r + '"' + (r === radius ? ' disabled' : '') + '>' + r / 1000 + ' km</button>'; }).join('') +
        '<button data-a="clear">✕ Clear</button></div><div class="vs-peaks hint">Looking for named peaks…</div>' +
        '<div class="hint">From the ~30 m terrain model; trees and buildings are not included.</div></div>';
      m.setPopupContent(html); m.openPopup();
      wire(m, q, res);
      peaks(q, radius, res, m);
    }).catch(function (err) { m.setPopupContent('<div class="pop-place"><b>Viewshed</b><div class="hint">Not possible here (' + esc(err.message) + ').</div></div>'); });
  }
  function wire(m, q, res) {
    var el = m.getPopup().getElement(); if (!el) return;
    el.querySelectorAll('button[data-r]').forEach(function (b) { b.onclick = function () { show(q, +b.dataset.r); }; });
    var c = el.querySelector('button[data-a=clear]'); if (c) c.onclick = function () { layer.clearLayers(); current = null; };
  }
  function peaks(q, radius, res, m) {
    if (!P.overpass) return;
    var dLat = radius * 1.4 / KY, dLng = radius * 1.4 / KX(q[0]);
    P.overpass('[out:json][timeout:30];node["natural"="peak"]["name"](' + [q[0] - dLat, q[1] - dLng, q[0] + dLat, q[1] + dLng].map(function (v) { return v.toFixed(4); }).join(',') + ');out;', 35000)
      .then(function (js) {
        var seen = (js.elements || []).map(function (e) { var r = res.canSee([e.lat, e.lon]); return r && r.visible ? { name: e.tags.name, ele: e.tags.ele, d: r.d, brg: r.brg, lat: e.lat, lon: e.lon } : null; })
          .filter(Boolean).sort(function (a, b) { return a.d - b.d; });
        var el = m.getPopup().getElement(), box = el && el.querySelector('.vs-peaks'); if (!box) return;
        box.classList.remove('hint');
        box.innerHTML = seen.length ? '<b>Visible peaks</b> (' + seen.length + '):<div class="vs-list">' + seen.slice(0, 40).map(function (p) {
          return '<div data-ll="' + p.lat + ',' + p.lon + '">' + esc(p.name) + (p.ele ? ' <span class="hint">' + Math.round(parseFloat(p.ele)) + ' m</span>' : '') +
            ' <span class="hint">· ' + (p.d / 1000).toFixed(1) + ' km · ' + Math.round(p.brg) + '°</span></div>'; }).join('') + '</div>'
          : '<span class="hint">No named peaks in view (OpenStreetMap).</span>';
        box.querySelectorAll('[data-ll]').forEach(function (d) {
          d.onclick = function () {
            var ll = d.dataset.ll.split(',').map(Number);
            L.polyline([q, ll], { color: '#e65100', weight: 2, dashArray: '2 5', interactive: false }).addTo(layer);
          };
        });
      }).catch(function () { var el = m.getPopup().getElement(), box = el && el.querySelector('.vs-peaks'); if (box) box.textContent = ''; });
  }
  P.menuItems.push(function (ll) { return [{ label: 'What can I see from here? (viewshed)', icon: '👁', action: function () { show([ll.lat, ll.lng]); } }]; });
  P.viewshed = { show: show, compute: compute };
})();
