/* Terrain overlays computed in the browser from the Terrarium elevation tiles: slope angle shading, hillshade, and sun &
   shadow for a chosen date and time (cast shadows from the surrounding terrain). */
(function () {
  'use strict';
  var P = window.Planner; if (!P || !P.elevation || !P.elevation.tile) return;
  var map = P.map, U = P.util, saved = P.saved;
  var DZ = P.elevation.Z;        // finest elevation zoom used (13: ~16 m per pixel at 34 degrees)

  /** A sampler over the elevation tiles at zoom zs covering global pixel box [x0..x1]x[y0..y1] (with margin). */
  function sampler(zs, x0, y0, x1, y1) {
    var tx0 = Math.floor(x0 / 256), tx1 = Math.floor(x1 / 256), ty0 = Math.floor(y0 / 256), ty1 = Math.floor(y1 / 256), n = Math.pow(2, zs);
    var list = [];
    for (var ty = ty0; ty <= ty1; ty++) for (var tx = tx0; tx <= tx1; tx++) if (ty >= 0 && ty < n) list.push([((tx % n) + n) % n, ty, tx]);
    return Promise.all(list.map(function (t) { return P.elevation.tile(zs, t[0], t[1]); })).then(function (arr) {
      var tiles = {};
      list.forEach(function (t, k) { tiles[t[2] + '/' + t[1]] = arr[k] || null; });
      function raw(px, py) {
        var t = tiles[Math.floor(px / 256) + '/' + Math.floor(py / 256)];
        if (!t) return NaN;
        return t[(py & 255) * 256 + (px & 255)];
      }
      return {
        raw: raw,
        at: function (gx, gy) {      // bilinear
          var x = Math.floor(gx), y = Math.floor(gy), fx = gx - x, fy = gy - y;
          var a = raw(x, y), b = raw(x + 1, y), c = raw(x, y + 1), d = raw(x + 1, y + 1);
          return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
        }
      };
    });
  }
  function cellSize(zs, gy) {                // metres per elevation pixel at global pixel row gy
    var n = 256 * Math.pow(2, zs), lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * gy / n)));
    return 40075016.686 * Math.cos(lat) / n;
  }

  // ---------------- colour scales ----------------
  var SLOPE = [[15, 'rgba(206,230,120,0.45)'], [20, 'rgba(250,232,90,0.55)'], [25, 'rgba(250,180,60,0.6)'], [30, 'rgba(245,120,40,0.62)'],
    [35, 'rgba(225,45,45,0.62)'], [40, 'rgba(200,40,160,0.62)'], [45, 'rgba(120,50,190,0.65)'], [55, 'rgba(30,30,90,0.7)']];
  var slopeRGBA = SLOPE.map(function (s) { var m = /rgba\((\d+),(\d+),(\d+),([\d.]+)\)/.exec(s[1]); return [s[0], +m[1], +m[2], +m[3], Math.round(+m[4] * 255)]; });

  /** A terrain overlay: kind = 'slope' | 'hillshade' | 'sun'. */
  var TerrainLayer = L.GridLayer.extend({
    options: { maxNativeZoom: 15, minZoom: 8, tileSize: 256, opacity: 1, updateWhenZooming: false, keepBuffer: 1 },
    createTile: function (coords, done) {
      var tile = document.createElement('canvas'); tile.width = tile.height = 256;
      var kind = this.options.kind, z = coords.z, zs = Math.min(z, DZ), f = Math.pow(2, z - zs);
      var gx0 = coords.x * 256 / f, gy0 = coords.y * 256 / f, span = 256 / f;
      var cs = cellSize(zs, gy0 + span / 2);
      var margin = kind === 'sun' ? Math.min(600, Math.ceil(7000 / cs)) : 2;
      var self = this;
      sampler(zs, gx0 - margin, gy0 - margin, gx0 + span + margin, gy0 + span + margin).then(function (S) {
        var ctx = tile.getContext('2d'), img = ctx.createImageData(256, 256), px = img.data;
        var sun = kind === 'sun' ? sunAt(coords) : null;
        for (var j = 0; j < 256; j++) {
          var gy = gy0 + (j + 0.5) / f - 0.5;
          for (var i = 0; i < 256; i++) {
            var gx = gx0 + (i + 0.5) / f - 0.5, o = (j * 256 + i) * 4;
            var h = S.at(gx, gy); if (isNaN(h)) continue;
            var dzdx = (S.at(gx + 1, gy) - S.at(gx - 1, gy)) / (2 * cs), dzdy = (S.at(gx, gy + 1) - S.at(gx, gy - 1)) / (2 * cs);
            if (kind === 'slope') {
              var deg = Math.atan(Math.sqrt(dzdx * dzdx + dzdy * dzdy)) * 57.2958;
              for (var k = slopeRGBA.length - 1; k >= 0; k--) if (deg >= slopeRGBA[k][0]) { px[o] = slopeRGBA[k][1]; px[o + 1] = slopeRGBA[k][2]; px[o + 2] = slopeRGBA[k][3]; px[o + 3] = slopeRGBA[k][4]; break; }
            } else if (kind === 'hillshade') {
              // multidirectional hillshade, drawn as shadow only (works over any base map)
              var sl = Math.atan(1.6 * Math.sqrt(dzdx * dzdx + dzdy * dzdy)), asp = Math.atan2(dzdy, -dzdx), hs = 0;
              [[315, 0.45], [270, 0.25], [360, 0.2], [225, 0.1]].forEach(function (d) {
                var az = (360 - d[0] + 90) * Math.PI / 180, zen = 45 * Math.PI / 180;
                hs += d[1] * Math.max(0, Math.cos(zen) * Math.cos(sl) + Math.sin(zen) * Math.sin(sl) * Math.cos(az - asp));
              });
              var a = Math.max(0, Math.min(1, (0.78 - hs) / 0.78));
              px[o] = 20; px[o + 1] = 25; px[o + 2] = 40; px[o + 3] = Math.round(a * 140);
            } else {
              // sun: night, faces turned away from the sun, and shadows cast by terrain towards the sun
              if (sun.alt <= 0) { px[o] = 10; px[o + 1] = 15; px[o + 2] = 45; px[o + 3] = 150; continue; }
              var nx = -dzdx, ny = dzdy, nz = 1, nl = Math.sqrt(nx * nx + ny * ny + 1);       // surface normal (x east, y north, z up)
              var inc = (nx * sun.sx + ny * sun.sy + nz * sun.sz) / nl;
              var shade = inc <= 0;
              if (!shade) {
                // walk towards the sun in elevation pixels
                var step = 1, dd = 1.5, maxD = margin;
                while (dd < maxD) {
                  var rx = gx + sun.dx * dd, ry = gy + sun.dy * dd, th = S.raw(Math.round(rx), Math.round(ry));
                  var rayH = h + dd * cs * sun.tan;
                  if (rayH > 3600) break;
                  if (th > rayH + 1) { shade = true; break; }
                  dd += step; step *= 1.08;
                }
              }
              if (shade) { px[o] = 25; px[o + 1] = 35; px[o + 2] = 80; px[o + 3] = 120; }
              else if (inc < 0.35) { px[o] = 25; px[o + 1] = 35; px[o + 2] = 80; px[o + 3] = Math.round((0.35 - inc) / 0.35 * 70); }      // grazing light
              else if (inc > 0.85) { px[o] = 255; px[o + 1] = 210; px[o + 2] = 60; px[o + 3] = Math.round((inc - 0.85) / 0.15 * 55); }    // full sun on the slope
            }
          }
        }
        ctx.putImageData(img, 0, 0);
        done(null, tile);
      }).catch(function (err) { done(err, tile); });
      return tile;
    }
  });
  function sunAt(coords) {
    var n = Math.pow(2, coords.z), lng = (coords.x + 0.5) / n * 360 - 180, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (coords.y + 0.5) / n))) * 57.2958;
    var s = P.sun.position(sunTime(), lat, lng), az = s.az * Math.PI / 180, alt = s.alt * Math.PI / 180;
    // direction towards the sun: in elevation pixels dx (east) and dy (south = +y), and as a unit vector
    return { alt: s.alt, tan: Math.tan(alt), dx: Math.sin(az), dy: -Math.cos(az), sx: Math.sin(az) * Math.cos(alt), sy: Math.cos(az) * Math.cos(alt), sz: Math.sin(alt) };
  }

  // ---------------- sun time: the planned start by default, or chosen on a slider ----------------
  function sunTime() {
    var d = saved.sunAt ? new Date(saved.sunAt) : (P.startDate ? P.startDate() : new Date());
    return isNaN(d) ? new Date() : d;
  }

  var layers = { slope: new TerrainLayer({ kind: 'slope' }), hillshade: new TerrainLayer({ kind: 'hillshade' }), sun: new TerrainLayer({ kind: 'sun', opacity: 1 }) };
  P.layerControl.addOverlay(layers.slope, 'Slope angle (terrain model)');
  P.layerControl.addOverlay(layers.hillshade, 'Hillshade (terrain model)');
  P.layerControl.addOverlay(layers.sun, 'Sun & shadow (date/time)');

  // legend / controls in the bottom-left corner while a layer is on
  var box = L.control({ position: 'bottomleft' });
  box.onAdd = function () { var d = L.DomUtil.create('div', 'terrain-box'); L.DomEvent.disableClickPropagation(d); L.DomEvent.disableScrollPropagation(d); return d; };
  box.addTo(map);
  var boxEl = box.getContainer();
  function pad2(v) { return (v < 10 ? '0' : '') + v; }
  function renderBox() {
    var html = '';
    if (map.hasLayer(layers.slope)) {
      html += '<div class="tb-sec"><b>Slope angle</b><div class="tb-leg">' + SLOPE.map(function (s, i) {
        return '<span><i style="background:' + s[1] + '"></i>' + s[0] + (SLOPE[i + 1] ? '–' + SLOPE[i + 1][0] : '+') + '°</span>'; }).join('') + '</div>' +
        '<div class="hint" style="margin:2px 0 0">From the ~30 m terrain model: short cliffs and steps are smoothed.</div></div>';
    }
    if (map.hasLayer(layers.sun)) {
      var t = sunTime(), c = map.getCenter(), s = P.sun.position(t, c.lat, c.lng), tt = P.sun.times(t, c.lat, c.lng);
      var mins = t.getHours() * 60 + t.getMinutes();
      html += '<div class="tb-sec"><b>Sun &amp; shadow</b> <span class="hint">' + (s.alt > 0 ? 'sun ' + Math.round(s.alt) + '° up, from ' + Math.round(s.az) + '°' : 'sun below the horizon') + '</span>' +
        '<div class="tb-row"><input type="date" id="sun-date" value="' + t.getFullYear() + '-' + pad2(t.getMonth() + 1) + '-' + pad2(t.getDate()) + '">' +
        '<b id="sun-clock">' + pad2(t.getHours()) + ':' + pad2(t.getMinutes()) + '</b>' +
        '<button id="sun-start" class="icon-btn" title="Use the planned start time">start</button><button id="sun-play" class="icon-btn" title="Play the day">▶</button></div>' +
        '<input type="range" id="sun-time" min="' + (isNaN(tt.dawn) ? 240 : Math.floor((tt.dawn.getHours() * 60 + tt.dawn.getMinutes()) / 15) * 15) + '" max="' +
        (isNaN(tt.dusk) ? 1260 : Math.ceil((tt.dusk.getHours() * 60 + tt.dusk.getMinutes()) / 15) * 15) + '" step="15" value="' + mins + '" style="width:100%">' +
        '<div class="tb-leg"><span><i style="background:rgba(25,35,80,.5)"></i>shadow</span><span><i style="background:rgba(255,210,60,.35)"></i>full sun on the slope</span>' +
        (isNaN(tt.sunrise) ? '' : '<span class="hint">sunrise ' + pad2(tt.sunrise.getHours()) + ':' + pad2(tt.sunrise.getMinutes()) + ' · sunset ' + pad2(tt.sunset.getHours()) + ':' + pad2(tt.sunset.getMinutes()) + '</span>') + '</div></div>';
    }
    boxEl.innerHTML = html; boxEl.hidden = !html;
    if (!map.hasLayer(layers.sun)) return;
    var redrawT = null;
    function setTime(d, now) {
      saved.sunAt = d.toISOString(); P.persist();
      U.$('sun-clock').textContent = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
      clearTimeout(redrawT); redrawT = setTimeout(function () { layers.sun.redraw(); renderBoxSoon(); }, now ? 0 : 250);
    }
    U.$('sun-time').oninput = function () { var d = sunTime(), v = +this.value; d.setHours(Math.floor(v / 60), v % 60, 0, 0); setTime(d); };
    U.$('sun-date').onchange = function () { var p = this.value.split('-'), d = sunTime(); d.setFullYear(+p[0], +p[1] - 1, +p[2]); setTime(d, true); };
    U.$('sun-start').onclick = function () { delete saved.sunAt; P.persist(); layers.sun.redraw(); renderBox(); };
    U.$('sun-play').onclick = function () {
      if (playing) { clearInterval(playing); playing = null; this.textContent = '▶'; return; }
      var sl = U.$('sun-time'), btn = this; btn.textContent = '❚❚';
      playing = setInterval(function () {
        var v = +sl.value + 30; if (v > +sl.max) v = +sl.min;
        sl.value = v; var d = sunTime(); d.setHours(Math.floor(v / 60), v % 60, 0, 0);
        saved.sunAt = d.toISOString(); U.$('sun-clock').textContent = pad2(d.getHours()) + ':' + pad2(d.getMinutes()); layers.sun.redraw();
      }, 1400);
    };
  }
  var playing = null, boxT = null;
  function renderBoxSoon() { clearTimeout(boxT); boxT = setTimeout(function () { if (!document.activeElement || document.activeElement.id !== 'sun-time') renderBox(); }, 300); }
  map.on('overlayadd overlayremove', function (e) {
    if (e.layer === layers.sun && e.type === 'overlayremove' && playing) { clearInterval(playing); playing = null; }
    renderBox(); persistLayers();
  });
  map.on('moveend', function () { if (map.hasLayer(layers.sun)) renderBoxSoon(); });
  P.on('startchange', function () { if (!saved.sunAt && map.hasLayer(layers.sun)) { layers.sun.redraw(); renderBox(); } });
  function persistLayers() { saved.terrainLayers = Object.keys(layers).filter(function (k) { return map.hasLayer(layers[k]); }); P.persist(); }
  (saved.terrainLayers || []).forEach(function (k) { if (layers[k]) layers[k].addTo(map); });
  renderBox();
  P.terrain = { layers: layers, sampler: sampler, cellSize: cellSize };
})();
