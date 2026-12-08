/* Route tools: out and back, back to the start (routed or straight), km markers and direction arrows on the line,
   a share link (the line and its waypoints packed into the URL), KML and GeoJSON export. */
(function () {
  'use strict';
  var P = window.Planner; if (!P) return;
  var map = P.map, U = P.util, esc = U.escapeXml, saved = P.saved;
  function mark(q, k) { var o = [q[0], q[1]]; if (k) o.push(k); return o; }

  // ---------------- line tools ----------------
  function outAndBack() {
    var pts = P.points(), n = pts.length; if (n < 2) { P.toast('Draw a line first.', 3000); return; }
    var k = pts.map(function (q) { return q[2]; });
    var rev = pts.slice().reverse().map(function (q, j) { return mark(q, j < n - 1 ? k[n - 2 - j] : ''); });
    P.setPoints(pts.slice(0, n - 1).concat([mark(pts[n - 1], rev[0][2])], rev.slice(1)));
    P.toast('Out and back: the way back follows the same line.', 3000);
  }
  function backToStart(routed) {
    var pts = P.points(); if (pts.length < 2) { P.toast('Draw a line first.', 3000); return; }
    var s = [pts[0][0], pts[0][1]];
    if (routed) P.routeTo(s); else P.setPoints(pts.concat([s]));
  }

  // ---------------- km markers and direction arrows ----------------
  var kmLayer = L.layerGroup().addTo(map);
  if (saved.kmMarks === undefined) saved.kmMarks = true;
  function drawKm() {
    kmLayer.clearLayers();
    var prof = P.profile(), al = P.activeLine();
    if (!saved.kmMarks || !prof || prof.d.length < 2 || (al && !al.visible)) return;
    var z = map.getZoom(), total = prof.d[prof.d.length - 1];
    if (z < 11) return;
    var every = z >= 14 ? 1000 : z >= 13 ? (total > 30000 ? 5000 : 1000) : z >= 12 ? 5000 : 10000;
    var b = map.getBounds().pad(0.2), i = 0, col = (al && al.color) || '#c2185b', kmPx = [];
    for (var km = every; km < total; km += every) {
      while (i < prof.d.length - 1 && prof.d[i] < km) i++;
      var q = prof.p[i];
      if (!b.contains(q)) continue;
      kmPx.push(map.latLngToLayerPoint(q));
      // a small tag in the line's colour, white text (drawn with HTML/CSS only: looks the same on every system)
      var lab = String(Math.round(km / 1000));
      L.marker(q, { icon: L.divIcon({ className: 'km-tag', html: '<b style="background:' + col + '">' + lab + '</b>', iconSize: [lab.length > 1 ? 22 : 16, 14], iconAnchor: [lab.length > 1 ? 11 : 8, 7] }),
                    interactive: false, keyboard: false, zIndexOffset: -100 }).addTo(kmLayer);
    }
    // direction arrows: a white chevron drawn on the line, about every 150 px, not next to a km tag
    var mPerPx = 40075016.686 * Math.cos(map.getCenter().lat * Math.PI / 180) / (256 * Math.pow(2, z)), gap = Math.max(60, 150 * mPerPx), next = gap / 2;
    for (var j = 1; j < prof.d.length - 1; j++) {
      if (prof.d[j] < next) continue;
      next = prof.d[j] + gap;
      if (!b.contains(prof.p[j])) continue;
      var here = map.latLngToLayerPoint(prof.p[j]);
      if (kmPx.some(function (k) { return k.distanceTo(here) < 30; })) continue;
      var a = map.latLngToLayerPoint(prof.p[Math.max(0, j - 3)]), c = map.latLngToLayerPoint(prof.p[Math.min(prof.d.length - 1, j + 3)]);
      var ang = Math.atan2(c.y - a.y, c.x - a.x) * 180 / Math.PI;
      var chev = 'M5.5 4 L10.5 8 L5.5 12';
      L.marker(prof.p[j], { icon: L.divIcon({ className: 'dir-chev', iconSize: [16, 16], iconAnchor: [8, 8],
        html: '<svg width="16" height="16" viewBox="0 0 16 16" style="transform:rotate(' + ang.toFixed(0) + 'deg)">' +
          '<path d="' + chev + '" fill="none" stroke="' + col + '" stroke-width="4.6" stroke-linecap="round" stroke-linejoin="round"/>' +
          '<path d="' + chev + '" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>' }),
        interactive: false, keyboard: false }).addTo(kmLayer);
    }
  }
  P.on('profile', drawKm);
  P.on('lines', drawKm);
  map.on('zoomend moveend', drawKm);

  // ---------------- share link ----------------
  function encodePolyline(pts) {      // Google polyline algorithm, 5 decimals
    var out = '', plat = 0, plng = 0;
    function enc(v) { v = v < 0 ? ~(v << 1) : v << 1; var s = ''; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); }
    pts.forEach(function (q) { var la = Math.round(q[0] * 1e5), ln = Math.round(q[1] * 1e5); out += enc(la - plat) + enc(ln - plng); plat = la; plng = ln; });
    return out;
  }
  function decodePolyline(s) {
    var i = 0, la = 0, ln = 0, out = [];
    function dec() { var r = 0, sh = 0, b; do { b = s.charCodeAt(i++) - 63; r |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20); return r & 1 ? ~(r >> 1) : r >> 1; }
    while (i < s.length) { la += dec(); ln += dec(); out.push([la / 1e5, ln / 1e5]); }
    return out;
  }
  /** Douglas-Peucker in metres, keeping terrain-mark changes. */
  function simplify(pts, tol) {
    if (pts.length < 3) return pts.slice();
    var keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    for (var k = 1; k < pts.length; k++) if ((pts[k][2] || '') !== (pts[k - 1][2] || '')) { keep[k] = 1; keep[k - 1] = 1; }
    var kx = Math.cos(pts[0][0] * Math.PI / 180) * 111320, ky = 110540, stack = [[0, pts.length - 1]];
    while (stack.length) {
      var seg = stack.pop(), a = seg[0], b = seg[1], best = -1, bd = tol;
      var ax = pts[a][1] * kx, ay = pts[a][0] * ky, bx = pts[b][1] * kx, by = pts[b][0] * ky, dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      for (var i = a + 1; i < b; i++) {
        var px = pts[i][1] * kx, py = pts[i][0] * ky, t = L2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2)) : 0;
        var d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
        if (d > bd) { bd = d; best = i; }
      }
      if (best > 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
    }
    return pts.filter(function (_, i) { return keep[i]; });
  }
  function b64url(bytes) { var s = ''; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function unb64url(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; var b = atob(s), out = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) out[i] = b.charCodeAt(i); return out; }
  function pipe(bytes, stream) { return new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer().then(function (b) { return new Uint8Array(b); }); }
  function shareLink() {
    var al = P.activeLine(), pts = P.points();
    if (!al || pts.length < 2) { P.toast('Draw or open a line first.', 3000); return; }
    var sp = simplify(pts, 2), marks = '';
    sp.forEach(function (q) { marks += q[2] || '-'; });
    var obj = { v: 1, n: al.name || 'Route', p: encodePolyline(sp), m: /[rb]/.test(marks) ? marks : undefined,
      w: (al.wpts || []).map(function (w) { return [Math.round(w.lat * 1e5) / 1e5, Math.round(w.lng * 1e5) / 1e5, w.name || '', w.type || 'note', w.sleep ? 1 : 0, w.note || '']; }) };
    if (!obj.w.length) delete obj.w;
    var raw = new TextEncoder().encode(JSON.stringify(obj));
    (typeof CompressionStream === 'function' ? pipe(raw, new CompressionStream('deflate-raw')).then(function (z) { return 'z' + b64url(z); }) : Promise.resolve('j' + b64url(raw)))
      .then(function (enc) {
        var url = location.origin + location.pathname + '#share=' + enc;
        if (navigator.share && /Mobi|Android/i.test(navigator.userAgent)) navigator.share({ title: obj.n, url: url }).catch(function () { U.copyText(url); });
        else U.copyText(url);
        P.toast('Share link copied (' + sp.length + ' points' + (obj.w ? ', ' + obj.w.length + ' waypoints' : '') + '). Whoever opens it gets the line as a new line.', 6000);
      });
  }
  function openShared() {
    var m = /#share=([zj])([A-Za-z0-9_-]+)/.exec(location.hash); if (!m) return;
    var bytes = unb64url(m[2]);
    (m[1] === 'z' ? pipe(bytes, new DecompressionStream('deflate-raw')) : Promise.resolve(bytes)).then(function (b) {
      var o = JSON.parse(new TextDecoder().decode(b)), pts = decodePolyline(o.p);
      if (o.m) pts = pts.map(function (q, i) { var c = o.m.charAt(i); return c === 'r' || c === 'b' ? [q[0], q[1], c] : q; });
      var l = P.newLine(o.n || 'Shared route', pts);
      l.wpts = (o.w || []).map(function (w) { return { id: Math.random().toString(36).slice(2, 9), lat: w[0], lng: w[1], name: w[2], type: w[3], sleep: !!w[4], note: w[5] || '' }; });
      P.saveLines(); P.emit('waypoints');
      history.replaceState(null, '', location.pathname + location.search);
      setTimeout(function () { map.fitBounds(L.latLngBounds(pts), { padding: [40, 40] }); }, 300);
      P.toast('Opened the shared line “' + (o.n || 'Shared route') + '”.', 5000);
    }).catch(function (err) { P.toast('Could not open the shared link: ' + err.message, 6000); });
  }
  // the lines are loaded from storage asynchronously: open the shared line once they are there
  var tries = 0;
  (function waitLines() { if (P.allLines().length || tries++ > 20) setTimeout(openShared, 300); else setTimeout(waitLines, 150); })();
  window.addEventListener('hashchange', openShared);

  // ---------------- KML / GeoJSON ----------------
  function download(name, text, type) {
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: type })); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }
  function exportAs(fmt) {
    var al = P.activeLine(), pts = P.points(), prof = P.profile();
    if (!al || pts.length < 2) { P.toast('Nothing to export yet.', 3000); return; }
    var name = al.name || 'Route', file = name.replace(/[^\w\- .]+/g, '_');
    var ele = function (q) { var e = P.elevation.at(q[0], q[1]); return isNaN(e) ? 0 : Math.round(e * 10) / 10; };
    if (fmt === 'geojson') {
      var fc = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: name }, geometry: { type: 'LineString', coordinates: pts.map(function (q) { return [q[1], q[0], ele(q)]; }) } }]
        .concat((al.wpts || []).map(function (w) { return { type: 'Feature', properties: { name: w.name, type: w.type, desc: w.note }, geometry: { type: 'Point', coordinates: [w.lng, w.lat] } }; })) };
      download(file + '.geojson', JSON.stringify(fc), 'application/geo+json');
    } else {
      var k = '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>' + esc(name) + '</name>' +
        '<Style id="r"><LineStyle><color>ff5b18c2</color><width>4</width></LineStyle></Style>' +
        '<Placemark><name>' + esc(name) + '</name><styleUrl>#r</styleUrl><LineString><tessellate>1</tessellate><altitudeMode>clampToGround</altitudeMode><coordinates>' +
        pts.map(function (q) { return q[1].toFixed(7) + ',' + q[0].toFixed(7) + ',' + ele(q); }).join(' ') + '</coordinates></LineString></Placemark>' +
        (al.wpts || []).map(function (w) { return '<Placemark><name>' + esc(w.name || '') + '</name>' + (w.note ? '<description>' + esc(w.note) + '</description>' : '') + '<Point><coordinates>' + w.lng.toFixed(7) + ',' + w.lat.toFixed(7) + '</coordinates></Point></Placemark>'; }).join('') +
        '</Document></kml>\n';
      download(file + '.kml', k, 'application/vnd.google-earth.kml+xml');
    }
  }

  // ---------------- the ⋯ menu in the tools row ----------------
  var tools = document.querySelector('#sec-plan .btns.tools');
  if (tools) {
    var btn = document.createElement('button'); btn.id = 'more-tools'; btn.title = 'More: out and back, back to start, share link, KML / GeoJSON, km markers'; btn.innerHTML = '&#x22EF;';
    tools.appendChild(btn);
    btn.onclick = function (ev) {
      var has = P.points().length >= 2;
      P.showMenu(ev, 'Line tools', [
        { label: 'Out and back (return the same way)', icon: '↩', disabled: !has, action: outAndBack },
        { label: 'Route back to the start', icon: '⟲', disabled: !has, action: function () { backToStart(true); } },
        { label: 'Straight back to the start', icon: '⤺', disabled: !has, action: function () { backToStart(false); } },
        'sep',
        { label: 'Copy a share link', icon: '🔗', disabled: !has, action: shareLink },
        { label: 'Download as KML (Google Earth)', icon: '🌍', disabled: !has, action: function () { exportAs('kml'); } },
        { label: 'Download as GeoJSON', icon: '{ }', disabled: !has, action: function () { exportAs('geojson'); } },
        'sep',
        { label: (saved.kmMarks ? '✓ ' : '') + 'Km markers and direction arrows', icon: '①', action: function () { saved.kmMarks = !saved.kmMarks; P.persist(); drawKm(); } }
      ]);
    };
  }
  P.routeTools = { outAndBack: outAndBack, backToStart: backToStart, shareLink: shareLink, simplify: simplify, encodePolyline: encodePolyline, decodePolyline: decodePolyline };
})();
