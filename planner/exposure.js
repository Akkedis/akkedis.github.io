/* Wind exposure and UV along the line, at the hour you will be at each spot (day-by-day schedule from sun.js, forecast
   from Open-Meteo via weather.js). Wind: the forecast wind (10 m) adjusted for the terrain: sheltered where the ground
   upwind rises above you, more exposed on ridges and summits. UV: the forecast UV index, less in terrain or tree shade. */
(function () {
  'use strict';
  var P = window.Planner; if (!P || !P.forecast || !P.schedule) return;
  var U = P.util, saved = P.saved, map = P.map;
  var KY = 110540, KX = function (lat) { return Math.cos(lat * Math.PI / 180) * 111320; };

  var WIND = { calm: ['Calm (under 15 km/h)', '#c8e6c9'], breeze: ['Breezy (15–30)', '#81c784'], windy: ['Windy (30–45)', '#fdd835'],
    strong: ['Strong (45–60)', '#fb8c00'], gale: ['Dangerous gusts (60+)', '#c62828'] };
  var UV = { low: ['Low (0–2)', '#a5d6a7'], mod: ['Moderate (3–5)', '#fff176'], high: ['High (6–7)', '#ffb74d'], vhigh: ['Very high (8–10)', '#e53935'], ext: ['Extreme (11+)', '#8e24aa'], dark: ['No sun', '#cfd8dc'] };
  function windCat(gust) { return gust >= 60 ? 'gale' : gust >= 45 ? 'strong' : gust >= 30 ? 'windy' : gust >= 15 ? 'breeze' : 'calm'; }
  function uvCat(u) { return u === null ? 'dark' : u >= 11 ? 'ext' : u >= 8 ? 'vhigh' : u >= 6 ? 'high' : u >= 3 ? 'mod' : 'low'; }
  function compass(deg) { return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((deg % 360) + 360) % 360 / 45) % 8]; }

  /** Terrain factor for wind from bearing dir (where it comes from) at q (height h0): 0.35 sheltered ... 1.25 on a crest. */
  function shelter(q, h0, dir) {
    var kx = KX(q[0]), az = dir * Math.PI / 180, dy = Math.cos(az) / KY, dx = Math.sin(az) / kx, maxT = -1;
    for (var d = 50; d <= 1500; d += 50) {
      var h = P.elevation.at(q[0] + dy * d, q[1] + dx * d); if (isNaN(h)) continue;
      var t = (h - h0) / d; if (t > maxT) maxT = t;
    }
    var ang = Math.atan(maxT) * 180 / Math.PI;
    // a crest: higher than the ground 250 m around in most directions
    var higher = 0;
    for (var k = 0; k < 8; k++) {
      var a2 = k * Math.PI / 4, h2 = P.elevation.at(q[0] + Math.cos(a2) * 250 / KY, q[1] + Math.sin(a2) * 250 / kx);
      if (!isNaN(h2) && h0 >= h2 - 3) higher++;
    }
    if (ang > 10) return { f: 0.35, kind: 'sheltered' };
    if (ang > 4) return { f: 0.6, kind: 'partly sheltered' };
    if (higher >= 7) return { f: 1.25, kind: 'ridge / summit' };
    return { f: higher >= 5 ? 1.1 : 0.9, kind: 'open' };
  }

  var state = { prof: null, key: '', wind: null, uv: null, info: null, status: '' };
  function analyse() {
    var prof = P.profile(), sc = P.schedule();
    if (!prof || !sc) { state = { prof: null, status: '' }; render(); P.redraw(); return; }
    var key = prof.d.length + ':' + sc.t[0] + ':' + sc.t[sc.t.length - 1] + ':' + sc.days.length;
    if (state.prof === prof && state.key === key && state.wind) { render(); return; }
    var last = sc.t[sc.t.length - 1];
    if ((last - Date.now()) / 864e5 > 15.9) { state = { prof: prof, key: key, status: 'The walk is more than 16 days away: no forecast yet.' }; render(); P.redraw(); return; }
    if (last < Date.now() - 864e5) { state = { prof: prof, key: key, status: 'The start time is in the past: set a start time to see the forecast.' }; render(); P.redraw(); return; }
    // forecast spots: about every 3 km (at most 8), plus the high point
    var n = prof.p.length, total = prof.d[n - 1], every = Math.max(3000, total / 7), spots = [0], hiI = 0;
    for (var i = 1; i < n; i++) { if (prof.d[i] - prof.d[spots[spots.length - 1]] >= every) spots.push(i); if (prof.e[i] > prof.e[hiI]) hiI = i; }
    if (spots.indexOf(n - 1) < 0) spots.push(n - 1);
    if (spots.indexOf(hiI) < 0) { spots.push(hiI); spots.sort(function (a, b) { return a - b; }); }
    state = { prof: prof, key: key, status: 'Loading the forecast…' }; render();
    var token = state.token = {};
    var s0 = 90, w0 = 180, n0 = -90, e0 = -180, grid = [];
    prof.p.forEach(function (q) { s0 = Math.min(s0, q[0]); n0 = Math.max(n0, q[0]); w0 = Math.min(w0, q[1]); e0 = Math.max(e0, q[1]); });
    var pad = 0.02;
    for (var la = s0 - pad; la <= n0 + pad + 0.02; la += 0.02) for (var ln = w0 - pad; ln <= e0 + pad + 0.02; ln += 0.02) grid.push([la, ln]);
    Promise.all([Promise.all(spots.map(function (i) { return P.forecast(prof.p[i][0], prof.p[i][1], prof.e[i]); })),
                 P.elevation.load(grid.length > 900 ? prof.p.filter(function (_, k) { return k % 20 === 0; }) : grid)]).then(function (res) {
      if (state.token !== token || prof !== P.profile()) return;
      var fc = res[0], wind = new Array(n), uv = new Array(n), detail = new Array(n), sunSt = P.sunState && P.sunState(), cats = sunSt && sunSt.prof === prof ? sunSt.cats : null;
      var nearestSpot = function (i) { var b = 0; for (var k = 1; k < spots.length; k++) if (Math.abs(spots[k] - i) < Math.abs(spots[b] - i)) b = k; return b; };
      var lastW = null, lastU = null, lastD = null;
      for (var i2 = 0; i2 < n; i2++) {
        if (i2 % 5 && i2 !== n - 1 && lastW) { wind[i2] = lastW; uv[i2] = lastU; detail[i2] = lastD; continue; }
        var js = fc[nearestSpot(i2)], hz = js.hourly, hi = P.forecastHour(js, new Date(sc.t[i2]));
        if (hi < 0) { wind[i2] = lastW = 'calm'; uv[i2] = lastU = 'dark'; detail[i2] = lastD = null; continue; }
        var dir = hz.wind_direction_10m[hi], sh = shelter(prof.p[i2], prof.e[i2], dir);
        var gust = hz.wind_gusts_10m[hi] * sh.f, mean = hz.wind_speed_10m[hi] * sh.f;
        var u = hz.uv_index ? hz.uv_index[hi] : null, sunC = cats ? cats[i2] : 'sun';
        if (sunC === 'night' || sunC === 'dusk') u = null;
        else if (u !== null && (sunC === 'shade' || sunC === 'trees')) u = u * 0.35;      // diffuse sky only
        if (u !== null) u = u * (1 + Math.max(0, prof.e[i2] - (js.elevation || 0)) / 1000 * 0.08);   // higher up: a little more UV
        wind[i2] = lastW = windCat(gust); uv[i2] = lastU = uvCat(u === null ? null : Math.round(u));
        detail[i2] = lastD = { mean: mean, gust: gust, dir: dir, shelter: sh.kind, uv: u };
      }
      state.wind = wind; state.uv = uv; state.detail = detail; state.status = '';
      render(); P.redraw();
    }).catch(function (err) { if (state.token === token) { state.status = 'No forecast (' + err.message + ').'; render(); } });
  }

  // ---------------- sidebar: a sub-fold in "Start time & daylight" ----------------
  var day = U.$('day'), box = document.createElement('details');
  box.id = 'f-expo'; box.className = 'sub';
  box.innerHTML = '<summary>Wind &amp; UV <span id="expo-sum" class="fold-sum"></span></summary>' +
    '<label class="row" style="justify-content:flex-start;margin:2px 0" title="A band along the top of the elevation profile">On the profile <select id="expo-band"><option value="">nothing</option><option value="wind">wind</option><option value="uv">UV</option></select></label>' +
    '<div id="expo-info"></div>';
  if (day) day.appendChild(box); else U.$('sec-plan').appendChild(box);
  box.open = P.isOpen('f-expo', false);
  U.$('expo-band').value = saved.expoBand || '';
  U.$('expo-band').onchange = function () { saved.expoBand = this.value; P.persist(); P.redraw(); };
  var hl = L.layerGroup().addTo(map);

  function runs(arr, keyFn) {
    var out = [], prof = state.prof;
    for (var i = 1; i < arr.length; i++) {
      if (!keyFn(arr[i])) continue;
      var j = i; while (j + 1 < arr.length && keyFn(arr[j + 1])) j++;
      out.push({ i0: i - 1, i1: j, len: prof.d[j] - prof.d[i - 1] }); i = j;
    }
    return out;
  }
  function render() {
    var el = U.$('expo-info'), sum = U.$('expo-sum');
    if (!state.prof || !state.wind) { el.innerHTML = state.status ? '<div class="hint">' + U.escapeXml(state.status) + '</div>' : '<div class="hint">Draw or open a line.</div>'; sum.textContent = ''; return; }
    var prof = state.prof, sc = P.schedule(), hrs = function (arr) {
      var h = {}; for (var i = 1; i < arr.length; i++) { var dh = (sc.t[i] - sc.t[i - 1]) / 3600000; if (dh > 0 && dh < 6) h[arr[i]] = (h[arr[i]] || 0) + dh; } return h; };
    var hw = hrs(state.wind), hu = hrs(state.uv), html = '';
    // worst wind stretch
    var worst = null; state.detail.forEach(function (d, i) { if (d && (!worst || d.gust > worst.d.gust)) worst = { d: d, i: i }; });
    html += '<div class="wv-h"><span>Wind (gusts, with terrain)</span></div><div class="wv-bar">' + legendBar(WIND, state.wind) + '</div><div class="wv-leg">' + legend(WIND, hw, 'wind') + '</div>';
    if (worst) html += '<div class="hint">Windiest: ' + Math.round(worst.d.gust) + ' km/h gusts from ' + compass(worst.d.dir) + ' at km ' + (prof.d[worst.i] / 1000).toFixed(1) +
      ' (' + P.clockAtIndex(worst.i) + ', ' + worst.d.shelter + ')</div>';
    var exposed = runs(state.wind, function (c) { return c === 'strong' || c === 'gale'; });
    if (exposed.length) html += '<div class="day-warn">⚠ ' + U.fmtKm(exposed.reduce(function (s, r) { return s + r.len; }, 0)) + ' in strong or dangerous wind</div>';
    html += '<div class="wv-h" style="margin-top:5px"><span>UV index (with shade)</span></div><div class="wv-bar">' + legendBar(UV, state.uv) + '</div><div class="wv-leg">' + legend(UV, hu, 'uv') + '</div>';
    var hot = (hu.vhigh || 0) + (hu.ext || 0);
    if (hot > 0.25) html += '<div class="day-warn">☀ ' + U.fmtTime(hot) + ' at UV 8 or more: hat, sunscreen, cover up</div>';
    html += '<div class="hint">Forecast for the hour you are at each spot (Open-Meteo). Wind is for open ground at 10 m; terrain shelter from the ~30 m terrain model. Hover a colour to see it on the map.</div>';
    el.innerHTML = html;
    sum.textContent = (worst ? 'gusts to ' + Math.round(worst.d.gust) + ' km/h' : '') + (hot > 0.25 ? ' · UV 8+ ' + U.fmtTime(hot) : '');
    el.querySelectorAll('[data-k]').forEach(function (s) {
      s.onmouseenter = function () {
        hl.clearLayers(); var arr = s.dataset.v === 'wind' ? state.wind : state.uv, col = (s.dataset.v === 'wind' ? WIND : UV)[s.dataset.k][1];
        runs(arr, function (c) { return c === s.dataset.k; }).forEach(function (r) { L.polyline(prof.p.slice(r.i0, r.i1 + 1), { color: col, weight: 11, opacity: 0.6, interactive: false }).addTo(hl); });
      };
      s.onmouseleave = function () { hl.clearLayers(); };
    });
  }
  function legend(DEF, h, v) {
    return Object.keys(DEF).filter(function (k) { return h[k] > 1 / 60; }).map(function (k) {
      return '<span data-v="' + v + '" data-k="' + k + '"><i style="background:' + DEF[k][1] + '"></i>' + DEF[k][0] + ' <b>' + U.fmtTime(h[k]) + '</b></span>'; }).join('');
  }
  function legendBar(DEF, arr) {
    var prof = state.prof, total = prof.d[prof.d.length - 1] || 1, len = {};
    for (var i = 1; i < arr.length; i++) len[arr[i]] = (len[arr[i]] || 0) + prof.d[i] - prof.d[i - 1];
    return Object.keys(DEF).filter(function (k) { return len[k]; }).map(function (k) { return '<i style="width:' + (len[k] / total * 100).toFixed(2) + '%;background:' + DEF[k][1] + '" title="' + DEF[k][0] + ': ' + U.fmtKm(len[k]) + '"></i>'; }).join('');
  }
  // band on the profile, under the sun band
  P.chartLayers.push(function (ctx) {
    var v = saved.expoBand; if (!v || !state.wind || state.prof !== ctx.prof || ctx.mode === 'location') return '';
    var arr = v === 'wind' ? state.wind : state.uv, DEF = v === 'wind' ? WIND : UV, s = '', n = Math.min(arr.length, ctx.n), y = ctx.top + 6;
    for (var i = 1; i < n; i++) {
      var j = i; while (j + 1 < n && arr[j + 1] === arr[i]) j++;
      var x0 = ctx.X(ctx.ax[i - 1]), x1 = ctx.X(ctx.ax[j]), d = state.detail[i];
      if (isFinite(x0) && isFinite(x1)) s += '<rect x="' + x0.toFixed(1) + '" y="' + y + '" width="' + Math.max(0.5, x1 - x0).toFixed(1) + '" height="5" fill="' + DEF[arr[i]][1] + '"><title>' + DEF[arr[i]][0] +
        (d ? (v === 'wind' ? ' · gusts ' + Math.round(d.gust) + ' km/h from ' + compass(d.dir) + ' (' + d.shelter + ')' : d.uv !== null ? ' · UV ' + d.uv.toFixed(1) : '') : '') + '</title></rect>';
      i = j;
    }
    return s;
  });
  var timer = null;
  function update() { clearTimeout(timer); timer = setTimeout(analyse, 900); }
  P.on('profile', update); P.on('timecfg', update); P.on('startchange', update); P.on('waypoints', update);
  // the sun & shade analysis finishing changes the UV in shade: run again once it is there
  P.on('sunshade', function () { if (state.wind) { state.key = ''; update(); } });
  P.exposure = { state: function () { return state; } };
})();
