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
    // forecast spots: about every 5 km (at most 6), plus the high point (they snap to a ~2 km grid and are shared)
    var n = prof.p.length, total = prof.d[n - 1], every = Math.max(5000, total / 5), spots = [0], hiI = 0;
    for (var i = 1; i < n; i++) { if (prof.d[i] - prof.d[spots[spots.length - 1]] >= every) spots.push(i); if (prof.e[i] > prof.e[hiI]) hiI = i; }
    if (spots.indexOf(n - 1) < 0) spots.push(n - 1);
    if (spots.indexOf(hiI) < 0) { spots.push(hiI); spots.sort(function (a, b) { return a - b; }); }
    state = { prof: prof, key: key, status: 'Loading the forecast…' }; render();
    var token = state.token = {};
    var s0 = 90, w0 = 180, n0 = -90, e0 = -180, grid = [];
    prof.p.forEach(function (q) { s0 = Math.min(s0, q[0]); n0 = Math.max(n0, q[0]); w0 = Math.min(w0, q[1]); e0 = Math.max(e0, q[1]); });
    var pad = 0.02;
    for (var la = s0 - pad; la <= n0 + pad + 0.02; la += 0.02) for (var ln = w0 - pad; ln <= e0 + pad + 0.02; ln += 0.02) grid.push([la, ln]);
    var needDays = Math.ceil((last - Date.now()) / 864e5) + 1;
    Promise.all([Promise.all(spots.map(function (i) { return P.forecast(prof.p[i][0], prof.p[i][1], prof.e[i], { lite: true, days: needDays }); })),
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
        detail[i2] = lastD = { mean: mean, gust: gust, dir: dir, shelter: sh.kind, uv: u, temp: hz.temperature_2m[hi], feels: hz.apparent_temperature[hi],
          rain: hz.precipitation_probability[hi], mm: hz.precipitation[hi], code: hz.weather_code[hi], cloud: hz.cloud_cover[hi] };
      }
      state.wind = wind; state.uv = uv; state.detail = detail; state.status = '';
      state.sections = sections(prof, sc, detail);
      render(); P.redraw();
    }).catch(function (err) { if (state.token === token) { state.status = 'No forecast (' + err.message + ').'; render(); } });
  }

  // ---------------- sidebar: a sub-fold in "Start time & daylight" ----------------
  var day = U.$('day'), box = document.createElement('details');
  box.id = 'f-expo'; box.className = 'sub';
  box.innerHTML = '<summary>Weather along the route <span id="expo-sum" class="fold-sum"></span></summary>' +
    '<label class="row" style="justify-content:flex-start;margin:2px 0" title="On the elevation profile">On the profile <select id="expo-band"><option value="">nothing</option><option value="weather">weather each hour</option><option value="wind">wind</option><option value="uv">UV</option></select></label>' +
    '<div id="expo-info"></div>';
  if (day) day.appendChild(box); else U.$('sec-plan').appendChild(box);
  box.open = P.isOpen('f-expo', false);
  U.$('expo-band').value = saved.expoBand || '';
  U.$('expo-band').onchange = function () { saved.expoBand = this.value; P.persist(); P.redraw(); };
  var hl = L.layerGroup().addTo(map);

  /** Sections of the walk, one per clock hour (a new one at each full hour, and at each new day), with their weather. */
  function sections(prof, sc, detail) {
    var out = [], n = prof.p.length, cur = null;
    function close(i) {
      if (!cur) return;
      cur.i1 = i; cur.t1 = sc.t[i];
      var ds = [];
      for (var k = cur.i0; k <= cur.i1; k++) if (detail[k]) ds.push(detail[k]);
      if (ds.length) {
        var mid = detail[Math.round((cur.i0 + cur.i1) / 2)] || ds[0];
        cur.code = mid.code; cur.cloud = mid.cloud; cur.dir = mid.dir;
        cur.tMin = Math.min.apply(null, ds.map(function (d) { return d.temp; })); cur.tMax = Math.max.apply(null, ds.map(function (d) { return d.temp; }));
        cur.feels = Math.min.apply(null, ds.map(function (d) { return d.feels; }));
        cur.rain = Math.max.apply(null, ds.map(function (d) { return d.rain || 0; }));
        cur.mm = Math.max.apply(null, ds.map(function (d) { return d.mm || 0; }));
        cur.mean = Math.max.apply(null, ds.map(function (d) { return d.mean; })); cur.gust = Math.max.apply(null, ds.map(function (d) { return d.gust; }));
        out.push(cur);
      }
      cur = null;
    }
    for (var i = 0; i < n; i++) {
      var t = sc.t[i], hourStart = Math.floor(t / 3600000);
      if (!cur) { cur = { i0: i, t0: t, day: sc.day[i], h: hourStart }; continue; }
      if (sc.day[i] !== cur.day || hourStart !== cur.h) { close(i); cur = { i0: i, t0: t, day: sc.day[i], h: hourStart }; }
    }
    close(n - 1);
    // very short bits (under 10 min) join the section before
    for (var j = out.length - 1; j > 0; j--) if (out[j].t1 - out[j].t0 < 600000 && out[j].day === out[j - 1].day) { out[j - 1].i1 = out[j].i1; out[j - 1].t1 = out[j].t1; out.splice(j, 1); }
    return out;
  }
  function hhmm(t) { var d = new Date(t); return (d.getHours() < 10 ? '0' : '') + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes(); }
  function sky(code) { return P.wxCode ? P.wxCode(code) : ['', '']; }
  function rainCol(p) { return p >= 70 ? '#1565c0' : p >= 40 ? '#64b5f6' : p >= 20 ? '#bbdefb' : '#eef5fb'; }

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
    var hw = hrs(state.wind), hu = hrs(state.uv), html = '', multi = sc.days.length > 1;
    // the weather for each section of the walk
    html += '<label class="row" style="justify-content:flex-start;margin:2px 0" title="Weather badges along the line at each hour"><input type="checkbox" id="wx-map"' + (saved.wxMap ? ' checked' : '') + '> Show on the map</label>';
    html += '<table class="wx-sec"><tr><th>When</th><th>km</th><th></th><th>°C</th><th title="Chance of rain">Rain</th><th title="Wind with terrain shelter: average / gusts, km/h">Wind</th></tr>' +
      state.sections.map(function (sn, k) {
        var w = sky(sn.code);
        return '<tr data-s="' + k + '"' + (sn.rain >= 60 || sn.gust >= 60 ? ' class="wx-bad"' : '') + '><td>' + (multi ? '<span class="hint">d' + (sn.day + 1) + '</span> ' : '') + hhmm(sn.t0) + '</td>' +
          '<td class="hint">' + (prof.d[sn.i0] / 1000).toFixed(1) + '–' + (prof.d[sn.i1] / 1000).toFixed(1) + '</td>' +
          '<td title="' + w[1] + ', cloud ' + sn.cloud + '%">' + w[0] + '</td>' +
          '<td><b>' + Math.round(sn.tMax) + '</b>' + (Math.round(sn.tMin) !== Math.round(sn.tMax) ? '<span class="hint">/' + Math.round(sn.tMin) + '</span>' : '') + '</td>' +
          '<td style="background:' + rainCol(sn.rain) + '">' + Math.round(sn.rain) + '%' + (sn.mm >= 0.5 ? ' <span class="hint">' + sn.mm.toFixed(1) + '</span>' : '') + '</td>' +
          '<td>' + (P.windArrow ? P.windArrow(sn.dir) : '') + Math.round(sn.mean) + '<span class="hint">/' + Math.round(sn.gust) + '</span></td></tr>';
      }).join('') + '</table>' +
      '<div class="hint">One row per hour of walking: the weather for the hour you are on that stretch. Hover a row to see the stretch on the map.</div>';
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
    el.querySelectorAll('tr[data-s]').forEach(function (tr) {
      var sn = state.sections[+tr.dataset.s];
      tr.onmouseenter = function () { hl.clearLayers(); L.polyline(prof.p.slice(sn.i0, sn.i1 + 1), { color: '#1565c0', weight: 11, opacity: 0.55, interactive: false }).addTo(hl); };
      tr.onmouseleave = function () { hl.clearLayers(); };
      tr.onclick = function () { map.fitBounds(L.latLngBounds(prof.p.slice(sn.i0, sn.i1 + 1)), { maxZoom: 15, padding: [40, 40] }); };
    });
    U.$('wx-map').onchange = function () { saved.wxMap = this.checked; P.persist(); drawBadges(); };
    drawBadges();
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
    if (v === 'weather') {
      // a rain-chance band and, at the start of each hour, the sky, temperature and rain chance
      var sw = '', lastX = -1e9;
      (state.sections || []).forEach(function (sn) {
        var x0 = ctx.X(ctx.ax[sn.i0]), x1 = ctx.X(ctx.ax[Math.min(sn.i1, ctx.n - 1)]); if (!isFinite(x0) || !isFinite(x1)) return;
        var w = sky(sn.code);
        sw += '<rect x="' + x0.toFixed(1) + '" y="' + (ctx.top + 6) + '" width="' + Math.max(0.5, x1 - x0).toFixed(1) + '" height="5" fill="' + rainCol(sn.rain) + '"><title>' + hhmm(sn.t0) + '–' + hhmm(sn.t1) + ': ' + w[1] + ', ' +
          Math.round(sn.tMax) + '°, rain ' + Math.round(sn.rain) + '%, wind ' + Math.round(sn.mean) + '/' + Math.round(sn.gust) + ' km/h from ' + compass(sn.dir) + '</title></rect>' +
          '<line x1="' + x0.toFixed(1) + '" x2="' + x0.toFixed(1) + '" y1="' + (ctx.top + 6) + '" y2="' + (ctx.top + ctx.h) + '" stroke="#1565c0" stroke-opacity="0.18"/>';
        if (x0 - lastX >= 72 && x0 < ctx.left + ctx.width - 40) {
          sw += '<text x="' + (x0 + 2).toFixed(1) + '" y="' + (ctx.top + 29) + '" font-size="12.5" fill="#0d47a1" stroke="#fff" stroke-width="3" paint-order="stroke"><tspan font-size="17">' + w[0] + '</tspan> ' + Math.round(sn.tMax) + '°' +
            (sn.rain >= 20 ? ' <tspan fill="#1565c0">' + Math.round(sn.rain) + '%</tspan>' : '') + '</text>' +
            '<text x="' + (x0 + 2).toFixed(1) + '" y="' + (ctx.top + 42) + '" font-size="10.5" fill="#5c6bc0" stroke="#fff" stroke-width="3" paint-order="stroke">' + hhmm(sn.t0) + '</text>';
          lastX = x0;
        }
      });
      return sw;
    }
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
  var badges = L.layerGroup().addTo(map);
  function drawBadges() {
    badges.clearLayers();
    if (!saved.wxMap || !state.sections || state.prof !== P.profile()) return;
    var al = P.activeLine(); if (al && !al.visible) return;
    var lastPt = null;
    state.sections.forEach(function (sn) {
      var q = state.prof.p[sn.i0], pt = map.latLngToContainerPoint(q);
      if (lastPt && lastPt.distanceTo(pt) < 70) return;       // keep badges apart at this zoom
      lastPt = pt;
      var w = sky(sn.code);
      L.marker(q, { interactive: true, keyboard: false, zIndexOffset: 200, icon: L.divIcon({ className: 'wx-badge', iconSize: null, iconAnchor: [0, 30],
        html: '<div><b>' + hhmm(sn.t0) + '</b> <span class="ic">' + w[0] + '</span> ' + Math.round(sn.tMax) + '°' + (sn.rain >= 20 ? ' <span class="r">' + Math.round(sn.rain) + '%</span>' : '') +
          (sn.gust >= 30 ? ' <span class="w">' + Math.round(sn.gust) + '</span>' : '') + '</div>' }) })
        .bindTooltip(w[1] + ', ' + Math.round(sn.tMax) + '° (feels ' + Math.round(sn.feels) + '°), rain ' + Math.round(sn.rain) + '%, wind ' + Math.round(sn.mean) + ' gusting ' + Math.round(sn.gust) + ' km/h from ' + compass(sn.dir))
        .addTo(badges);
    });
  }
  map.on('zoomend', drawBadges);
  P.on('lines', drawBadges);
  var timer = null;
  function update() { clearTimeout(timer); timer = setTimeout(analyse, 900); }
  P.on('profile', update); P.on('timecfg', update); P.on('startchange', update); P.on('waypoints', update);
  // the sun & shade analysis finishing changes the UV in shade: run again once it is there
  P.on('wxbusy', function (secs) {
    if (!state.wind && state.prof) { state.status = 'Open-Meteo is busy (too many requests): trying again in ' + secs + ' s…'; render(); }
  });
  P.on('sunshade', function () { if (state.wind) { state.key = ''; update(); } });
  P.exposure = { state: function () { return state; } };
})();
