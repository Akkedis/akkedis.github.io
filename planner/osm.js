/* OpenStreetMap data along the line: way types, surfaces, SAC difficulty, off-path stretches, path names, access.
   Data from the Overpass API (several public servers, tried in turn). Exposes Planner.overpass for other modules. */
(function () {
  'use strict';
  var P = window.Planner; if (!P) return;
  var map = P.map, U = P.util, esc = U.escapeXml;

  // ---------------- Overpass: one query, the servers tried in turn ----------------
  var ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter',
                   'https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
  var goodEp = 0;
  function overpass(query, timeoutMs) {
    var order = ENDPOINTS.map(function (_, i) { return (goodEp + i) % ENDPOINTS.length; });
    function attempt(k) {
      if (k >= order.length) return Promise.reject(new Error('no Overpass server answered'));
      var ctl = window.AbortController ? new AbortController() : null, timer = ctl && setTimeout(function () { ctl.abort(); }, timeoutMs || 30000);
      return fetch(ENDPOINTS[order[k]], { method: 'POST', body: 'data=' + encodeURIComponent(query), signal: ctl && ctl.signal,
                                         headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (js) { clearTimeout(timer); goodEp = order[k]; return js; })
        .catch(function () { clearTimeout(timer); return attempt(k + 1); });
    }
    return attempt(0);
  }
  P.overpass = overpass;

  // ---------------- categories ----------------
  var VIEWS = {
    way: { title: 'Way type', cats: {
      path: ['Path', '#2e7d32'], steps: ['Steps', '#1b5e20'], track: ['Track / jeep track', '#9e9d24'], minor: ['Minor road', '#78909c'],
      road: ['Road', '#37474f'], off: ['Off path', '#e53935'] } },
    surface: { title: 'Surface', cats: {
      paved: ['Paved', '#546e7a'], gravel: ['Gravel', '#bcaaa4'], natural: ['Natural (dirt, grass, sand)', '#8d6e63'], rock: ['Rock, stones', '#5d4037'],
      unknown: ['Not tagged', '#cfd8dc'], off: ['Off path', '#e53935'] } },
    sac: { title: 'Difficulty (SAC)', cats: {
      T1: ['T1 hiking', '#9ccc65'], T2: ['T2 mountain hiking', '#fdd835'], T3: ['T3 demanding mountain', '#fb8c00'], T4: ['T4 alpine hiking', '#e53935'],
      T5: ['T5 demanding alpine', '#8e24aa'], T6: ['T6 difficult alpine', '#212121'], none: ['Not graded', '#cfd8dc'], off: ['Off path', '#ef9a9a'] } }
  };
  var SAC = { hiking: 'T1', mountain_hiking: 'T2', demanding_mountain_hiking: 'T3', alpine_hiking: 'T4', demanding_alpine_hiking: 'T5', difficult_alpine_hiking: 'T6' };
  function wayCat(t) {
    var h = t.highway;
    if (h === 'steps') return 'steps';
    if (/^(path|footway|bridleway|cycleway|via_ferrata|corridor)$/.test(h)) return 'path';
    if (h === 'track') return 'track';
    if (/^(residential|unclassified|service|living_street|pedestrian|road|busway)$/.test(h)) return 'minor';
    return 'road';
  }
  function surfCat(t) {
    var s = t.surface || '';
    if (/^(asphalt|concrete|paved|paving_stones|sett|concrete:plates|concrete:lanes|cobblestone|metal|wood|chipseal|bricks)/.test(s)) return 'paved';
    if (/^(gravel|fine_gravel|compacted|pebblestone|unhewn_cobblestone)/.test(s)) return 'gravel';
    if (/^(rock|stone|stones|bare_rock|scree)/.test(s)) return 'rock';
    if (s) return 'natural';
    // untagged: roads are usually paved, tracks and paths not, but say "not tagged" rather than guess
    return 'unknown';
  }
  function sacCat(t) { return SAC[t.sac_scale] || (t.sac_scale ? 'T3' : 'none'); }

  // ---------------- fetching ways along the line (cached by 100 m cells) ----------------
  var ways = {}, covered = {}, pending = null;
  function cell(lat, lng) { return Math.round(lat * 900) + ':' + Math.round(lng * 900 * Math.cos(lat * Math.PI / 180)); }   // ~120 m cells
  function ensureWays(samples) {
    // samples: [[lat,lng]...]; query the corridor around samples not yet covered
    var runs = [], run = null;
    for (var i = 0; i < samples.length; i += 5) {          // every ~50 m
      var q = samples[i], c = cell(q[0], q[1]);
      if (covered[c]) { if (run) { runs.push(run); run = null; } continue; }
      if (!run) run = []; run.push(q);
    }
    if (run) runs.push(run);
    runs = runs.filter(function (r) { return r.length; });
    if (!runs.length) return Promise.resolve();
    // small bounding boxes (~2.5 km of line each) along the uncovered parts: quick for any Overpass server
    var parts = [];
    runs.forEach(function (r) {
      for (var k = 0; k < r.length; k += 50) {
        var chunk = r.slice(k, k + 51), s0 = 90, w0 = 180, n0 = -90, e0 = -180;
        chunk.forEach(function (q) { s0 = Math.min(s0, q[0]); n0 = Math.max(n0, q[0]); w0 = Math.min(w0, q[1]); e0 = Math.max(e0, q[1]); });
        var pad = 0.0006;
        parts.push('way["highway"](' + [s0 - pad, w0 - pad, n0 + pad, e0 + pad].map(function (v) { return v.toFixed(5); }).join(',') + ');');
      }
    });
    var query = '[out:json][timeout:40];(' + parts.join('') + ');out tags geom qt;';
    return overpass(query, 45000).then(function (js) {
      (js.elements || []).forEach(function (el) {
        if (el.type === 'way' && el.geometry) ways[el.id] = { id: el.id, tags: el.tags || {}, g: el.geometry.map(function (n) { return [n.lat, n.lon]; }) };
      });
      runs.forEach(function (r) { r.forEach(function (q) { covered[cell(q[0], q[1])] = 1; }); });
      buildIndex();
    });
  }
  // grid index of way segments, ~50 m cells
  var index = {}, GI = 2000;
  function buildIndex() {
    index = {};
    Object.keys(ways).forEach(function (id) {
      var g = ways[id].g;
      for (var i = 0; i < g.length - 1; i++) {
        var a = g[i], b = g[i + 1];
        var y0 = Math.floor(Math.min(a[0], b[0]) * GI), y1 = Math.floor(Math.max(a[0], b[0]) * GI);
        var x0 = Math.floor(Math.min(a[1], b[1]) * GI), x1 = Math.floor(Math.max(a[1], b[1]) * GI);
        if ((y1 - y0 + 1) * (x1 - x0 + 1) > 400) continue;
        for (var y = y0; y <= y1; y++) for (var x = x0; x <= x1; x++) (index[y + ':' + x] = index[y + ':' + x] || []).push([+id, i]);
      }
    });
  }
  /** Nearest way to point q (heading hd in radians or null): { id, d } within maxD metres, or null. */
  function nearest(q, hd, maxD) {
    var cy = Math.floor(q[0] * GI), cx = Math.floor(q[1] * GI), best = null, kx = Math.cos(q[0] * Math.PI / 180) * 111320, ky = 110540, seen = {};
    for (var y = cy - 1; y <= cy + 1; y++) for (var x = cx - 1; x <= cx + 1; x++) {
      (index[y + ':' + x] || []).forEach(function (e) {
        var key = e[0] + '/' + e[1]; if (seen[key]) return; seen[key] = 1;
        var g = ways[e[0]].g, a = g[e[1]], b = g[e[1] + 1];
        var ax = (a[1] - q[1]) * kx, ay = (a[0] - q[0]) * ky, bx = (b[1] - q[1]) * kx, by = (b[0] - q[0]) * ky;
        var dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
        var px = ax + t * dx, py = ay + t * dy, d = Math.sqrt(px * px + py * py);
        if (d > maxD) return;
        var score = d;
        if (hd !== null && L2) { var sa = Math.atan2(dy, dx), da = Math.abs(Math.sin(sa - hd)); score += 12 * da; }   // prefer ways going the same way
        if (!best || score < best.score) best = { id: e[0], d: d, score: score };
      });
    }
    return best;
  }

  // ---------------- matching the active profile ----------------
  var MATCH_D = 20;      // metres: further than this from any OSM way = off path
  function match(prof) {
    var p = prof.p, n = p.length, ids = new Array(n);
    for (var i = 0; i < n; i++) {
      var a = p[Math.max(0, i - 2)], b = p[Math.min(n - 1, i + 2)], kx = Math.cos(p[i][0] * Math.PI / 180);
      var hd = (a[0] !== b[0] || a[1] !== b[1]) ? Math.atan2(b[0] - a[0], (b[1] - a[1]) * kx) : null;
      var nb = nearest(p[i], hd, MATCH_D);
      ids[i] = nb ? nb.id : -1;
    }
    // smooth: runs shorter than 40 m take the surrounding value when both sides agree (crossings, junction wobble)
    var minRun = 4;
    for (var pass = 0; pass < 2; pass++) {
      var s = 0;
      while (s < n) {
        var e = s; while (e + 1 < n && ids[e + 1] === ids[s]) e++;
        if (e - s + 1 < minRun && s > 0 && e < n - 1) {
          var L = ids[s - 1], R = ids[e + 1];
          var fill = L === R ? L : (ids[s] === -1 ? null : (L === -1 && R === -1 ? -1 : null));
          if (fill !== null) for (var k = s; k <= e; k++) ids[k] = fill;
        }
        s = e + 1;
      }
    }
    return ids;
  }
  function catsFor(view, ids) {
    return ids.map(function (id) {
      if (id < 0) return 'off';
      var t = ways[id].tags;
      return view === 'way' ? wayCat(t) : view === 'surface' ? surfCat(t) : sacCat(t);
    });
  }

  // ---------------- UI: sidebar breakdown + profile band + map highlight ----------------
  var box = document.createElement('div'); box.id = 'ways'; box.className = 'ways';
  var slot = U.$('ways-slot');
  if (slot) slot.appendChild(box); else { var statsEl = U.$('stats'); statsEl.parentNode.insertBefore(box, statsEl.nextSibling); }
  var hlLayer = L.layerGroup().addTo(map);
  var state = { prof: null, ids: null, status: '' };
  var saved = P.saved;
  if (!saved.wayBand) saved.wayBand = 'way';

  function lengths(prof, cats) {
    var out = {}, d = prof.d;
    for (var i = 1; i < cats.length; i++) out[cats[i]] = (out[cats[i]] || 0) + (d[i] - d[i - 1]);
    return out;
  }
  function render() {
    var prof = state.prof;
    if (!prof || !state.ids) {
      box.innerHTML = state.status ? '<details id="f-ways" class="fold"><summary>Way types &amp; surfaces <span class="fold-sum">' +
        esc(/loading/.test(state.status) ? 'loading…' : 'unavailable') + '</span></summary><div class="hint">' + esc(state.status) + '</div></details>' : '';
      return;
    }
    var total = prof.d[prof.d.length - 1] || 1, html = '';
    ['way', 'surface', 'sac'].forEach(function (v) {
      var cats = catsFor(v, state.ids), len = lengths(prof, cats), defs = VIEWS[v].cats, keys = Object.keys(defs).filter(function (k) { return len[k] > 0; });
      if (v === 'sac' && keys.length === 1 && keys[0] === 'none') return;
      html += '<div class="wv"><div class="wv-h"><span>' + VIEWS[v].title + '</span>' +
        '<label title="Show this as a band along the bottom of the elevation profile (untick for none)"><input type="checkbox" class="wayband" value="' + v + '"' + (saved.wayBand === v ? ' checked' : '') + '> on profile</label></div>' +
        '<div class="wv-bar">' + keys.map(function (k) { return '<i data-v="' + v + '" data-k="' + k + '" style="width:' + (len[k] / total * 100).toFixed(2) + '%;background:' + defs[k][1] + '" title="' + esc(defs[k][0]) + ': ' + U.fmtKm(len[k]) + '"></i>'; }).join('') + '</div>' +
        '<div class="wv-leg">' + keys.map(function (k) { return '<span data-v="' + v + '" data-k="' + k + '"><i style="background:' + defs[k][1] + '"></i>' + esc(defs[k][0]) + ' <b>' + U.fmtKm(len[k]) + '</b></span>'; }).join('') + '</div></div>';
    });
    // names of the paths used, and warnings
    var byName = {}, priv = 0, bad = 0, d = prof.d;
    for (var i = 1; i < state.ids.length; i++) {
      var id = state.ids[i]; if (id < 0) continue;
      var t = ways[id].tags, dl = d[i] - d[i - 1];
      var nm = t.name || t.ref; if (nm) byName[nm] = (byName[nm] || 0) + dl;
      if (/^(private|no)$/.test(t.access || t.foot || '') && t.foot !== 'yes' && t.foot !== 'designated') priv += dl;
      if (/^(bad|horrible|no)$/.test(t.trail_visibility || '')) bad += dl;
    }
    var names = Object.keys(byName).sort(function (a, b) { return byName[b] - byName[a]; }).filter(function (k) { return byName[k] > 100; }).slice(0, 6);
    if (names.length) html += '<div class="wv-names">On: ' + names.map(function (k) { return esc(k) + ' <span class="hint">' + U.fmtKm(byName[k]) + '</span>'; }).join(', ') + '</div>';
    if (priv > 50) html += '<div class="wv-warn">⚠ ' + U.fmtKm(priv) + ' on paths tagged private or no access</div>';
    if (bad > 50) html += '<div class="wv-warn">⚠ ' + U.fmtKm(bad) + ' where the path is hard to see (trail_visibility)</div>';
    var off = lengths(prof, catsFor('way', state.ids)).off || 0;
    if (off > 100) html += '<div class="btns"><button id="ways-bundu" title="Mark the parts of the line that are not on any OSM path or road as bundu bashing in the time estimate">Mark ' + U.fmtKm(off) + ' off path as bundu bashing</button></div>';
    html += '<div class="hint wv-src">From OpenStreetMap (paths within ' + MATCH_D + ' m of the line). Hover a colour to see it on the map.</div>';
    box.innerHTML = '<details id="f-ways" class="fold" ' + (P.isOpen('f-ways', false) ? 'open' : '') + '><summary>Way types &amp; surfaces <span class="fold-sum">' +
      (off > 100 ? U.fmtKm(off) + ' off path' : '') + '</span></summary>' + html + '</details>';
    box.querySelectorAll('input.wayband').forEach(function (r) {
      r.onchange = function () {
        saved.wayBand = r.checked ? r.value : 'none';
        box.querySelectorAll('input.wayband').forEach(function (o) { if (o !== r) o.checked = false; });
        P.persist(); P.redraw();
      };
    });
    box.querySelectorAll('[data-k]').forEach(function (el) {
      el.onmouseenter = function () { highlight(el.dataset.v, el.dataset.k); };
      el.onmouseleave = function () { hlLayer.clearLayers(); };
    });
    var bb = box.querySelector('#ways-bundu'); if (bb) bb.onclick = markOffPath;
  }
  function highlight(view, k) {
    hlLayer.clearLayers();
    var prof = state.prof; if (!prof || !state.ids) return;
    var cats = catsFor(view, state.ids), runs = [], cur = null;
    for (var i = 0; i < cats.length; i++) {
      if (cats[i] === k) { if (!cur) { cur = [prof.p[Math.max(0, i - 1)]]; runs.push(cur); } cur.push(prof.p[i]); } else cur = null;
    }
    var col = VIEWS[view].cats[k][1];
    runs.forEach(function (r) { L.polyline(r, { color: col, weight: 11, opacity: 0.55, interactive: false }).addTo(hlLayer); });
  }
  /** Off-path parts as bundu bashing: line stretches (point to point) that are mostly off path. */
  function markOffPath() {
    var prof = state.prof; if (!prof) return;
    var pts = P.points().map(function (q) { return q.slice(); }), off = {}, all = {};
    for (var i = 1; i < prof.p.length; i++) { var s = prof.vi[i]; all[s] = (all[s] || 0) + 1; if (state.ids[i] < 0) off[s] = (off[s] || 0) + 1; }
    var n = 0;
    Object.keys(all).forEach(function (s) {
      if ((off[s] || 0) / all[s] > 0.6 && pts[s]) { pts[s] = [pts[s][0], pts[s][1], 'b']; n++; }
    });
    if (!n) { P.toast('Nothing to mark: the off-path parts are only short bits of longer stretches.', 4000); return; }
    P.setPoints(pts);
    P.toast(n + ' stretch' + (n > 1 ? 'es' : '') + ' marked as bundu bashing (×' + P.timeCfg().bundu + ' in the time estimate).', 5000);
  }
  // band along the bottom of the elevation profile
  P.chartLayers.push(function (ctx) {
    if (!state.ids || state.prof !== ctx.prof || saved.wayBand === 'none' || ctx.mode === 'location') return '';
    var view = saved.wayBand, cats = catsFor(view, state.ids), defs = VIEWS[view].cats, s = '', y = ctx.top + ctx.h - 7, n = Math.min(cats.length, ctx.n);
    for (var i = 1; i < n; i++) {
      var j = i; while (j + 1 < n && cats[j + 1] === cats[i]) j++;
      var x0 = ctx.X(ctx.ax[i - 1]), x1 = ctx.X(ctx.ax[j]);
      if (isFinite(x0) && isFinite(x1)) s += '<rect x="' + x0.toFixed(1) + '" y="' + y + '" width="' + Math.max(0.5, x1 - x0).toFixed(1) + '" height="7" fill="' + defs[cats[i]][1] + '"><title>' +
        esc(defs[cats[i]][0]) + ' · ' + U.fmtKm(ctx.prof.d[j] - ctx.prof.d[i - 1]) + (state.ids[i] >= 0 && ways[state.ids[i]].tags.name ? ' · ' + esc(ways[state.ids[i]].tags.name) : '') + '</title></rect>';
      i = j;
    }
    return s;
  });

  var timer = null;
  P.on('profile', function (prof) {
    clearTimeout(timer);
    if (!prof) { state = { prof: null, ids: null, status: '' }; hlLayer.clearLayers(); render(); return; }
    if (state.prof === prof && state.ids) return;            // same profile refined (LiDAR): nothing new
    timer = setTimeout(function () { analyse(prof); }, 700);
  });
  function analyse(prof) {
    if (prof !== P.profile()) return;
    state.prof = prof; state.ids = null; state.status = 'Way types: loading OpenStreetMap paths…';
    render();
    var token = pending = {};
    ensureWays(prof.p).then(function () {
      if (pending !== token || prof !== P.profile()) return;
      state.ids = match(prof); state.status = '';
      render(); P.redraw();
    }).catch(function (err) {
      if (pending !== token) return;
      state.status = 'Way types unavailable (' + err.message + ').'; render();
    });
  }
  P.ways = { state: function () { return state; }, cats: catsFor, VIEWS: VIEWS, data: function () { return ways; } };
})();
