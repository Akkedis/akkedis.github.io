/* Sun, daylight and shade: start date/time, finish time against sunset, and where along the line you will be in sun or
   in the shadow of the terrain at the time you get there (from the time estimate, the sun's position and the elevation
   tiles). Sun position and times: a compact port of the SunCalc formulas (V. Agafonkin, BSD licence). */
(function () {
  'use strict';
  var P = window.Planner; if (!P) return;
  var U = P.util, esc = U.escapeXml, saved = P.saved, map = P.map;

  // ---------------- sun position and times (SunCalc) ----------------
  var rad = Math.PI / 180, dayMs = 864e5, J1970 = 2440588, J2000 = 2451545, e = rad * 23.4397, J0 = 0.0009;
  function toDays(date) { return date.valueOf() / dayMs - 0.5 + J1970 - J2000; }
  function fromJulian(j) { return new Date((j + 0.5 - J1970) * dayMs); }
  function declination(l) { return Math.asin(Math.sin(e) * Math.sin(l)); }
  function rightAscension(l) { return Math.atan2(Math.sin(l) * Math.cos(e), Math.cos(l)); }
  function meanAnomaly(d) { return rad * (357.5291 + 0.98560028 * d); }
  function eclipticLongitude(M) { var C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)); return M + C + rad * 102.9372 + Math.PI; }
  /** Sun position: { az: compass bearing in degrees (0 = north, 90 = east), alt: degrees above the horizon }. */
  function position(date, lat, lng) {
    var lw = rad * -lng, phi = rad * lat, d = toDays(date), M = meanAnomaly(d), L = eclipticLongitude(M);
    var dec = declination(L), ra = rightAscension(L), H = rad * (280.16 + 360.9856235 * d) - lw - ra;
    var az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
    var alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
    return { az: (az / rad + 180) % 360, alt: alt / rad };
  }
  /** Sunrise, sunset, civil dawn and dusk, solar noon for the day of date (Date objects; invalid in polar day/night). */
  function times(date, lat, lng) {
    var lw = rad * -lng, phi = rad * lat, d = toDays(date), n = Math.round(d - J0 - lw / (2 * Math.PI));
    var ds = J0 + lw / (2 * Math.PI) + n, M = meanAnomaly(ds), L = eclipticLongitude(M), dec = declination(L);
    var Jnoon = J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
    function pair(h) {
      var w = Math.acos((Math.sin(h * rad) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec)));
      var a = J0 + (w + lw) / (2 * Math.PI) + n, Jset = J2000 + a + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
      return [fromJulian(Jnoon - (Jset - Jnoon)), fromJulian(Jset)];
    }
    var sr = pair(-0.833), cv = pair(-6);
    return { noon: fromJulian(Jnoon), sunrise: sr[0], sunset: sr[1], dawn: cv[0], dusk: cv[1] };
  }
  P.sun = { position: position, times: times };

  // ---------------- start date and time ----------------
  function pad2(v) { return (v < 10 ? '0' : '') + v; }
  function localInput(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  function defaultStart() { var d = new Date(); d.setDate(d.getDate() + 1); d.setHours(7, 0, 0, 0); return d; }
  function startDate() {
    var d = saved.startAt ? new Date(saved.startAt) : null;
    return d && !isNaN(d) ? d : defaultStart();
  }
  function clock(d) { return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  P.startDate = startDate;

  // ---------------- the schedule: clock time at each point, day by day ----------------
  // Waypoints marked "end of day" (camps, huts) split the line into days; the next day starts on the next date at that waypoint's
  // "next day starts" time (by default the same clock time as day 1).
  // Long stops (lunch) count once a day, halfway through that day's walking.
  var schedCache = null;
  function schedule() {
    var prof = P.profile(), est = P.estimate(); if (!prof || !est || est.length < 2) return null;
    var n = est.length, st = startDate(), ls = (P.timeCfg().stops || 0) / 60, cuts = [], cutW = {};
    if (P.waypoints) P.waypoints.placed().forEach(function (p) { if (p.w.sleep && p.i > 0 && p.i < n - 1 && cuts.indexOf(p.i) < 0) { cuts.push(p.i); cutW[p.i] = p.w; } });
    cuts.sort(function (a, b) { return a - b; });
    var key = st.getTime() + ':' + est[n - 1] + ':' + ls + ':' + cuts.map(function (i) { return i + '@' + (cutW[i].start || ''); }).join(',');
    if (schedCache && schedCache.prof === prof && schedCache.key === key) return schedCache.v;
    // walking time without the long stop that the estimate puts halfway through the whole line
    var base = est;
    if (ls > 0) { for (var k = 1; k < n; k++) if (est[k] - est[k - 1] >= ls * 0.98) { var kk = k; base = est.map(function (v, i) { return i >= kk ? v - ls : v; }); break; } }
    var bounds = [0].concat(cuts, [n - 1]), t = new Float64Array(n), day = new Int16Array(n), days = [];
    for (var d = 0; d < bounds.length - 1; d++) {
      var i0 = bounds[d], i1 = bounds[d + 1]; if (i1 <= i0) continue;
      var t0 = st.getTime() + days.length * 864e5, dur = base[i1] - base[i0], wStart = d > 0 ? cutW[i0] : null;
      if (wStart && /^\d{1,2}:\d{2}$/.test(wStart.start || '')) { var dd0 = new Date(t0), hm = wStart.start.split(':'); dd0.setHours(+hm[0], +hm[1], 0, 0); t0 = dd0.getTime(); }
      for (var i = i0; i <= i1; i++) { var h = base[i] - base[i0]; if (ls && h > dur / 2) h += ls; t[i] = t0 + h * 3600000; day[i] = days.length; }
      var q = prof.p[i0];
      days.push({ i0: i0, i1: i1, start: new Date(t0), finish: new Date(t0 + (dur + ls) * 3600000), sun: times(new Date(t0), q[0], q[1]), camp: wStart });
    }
    var v = { t: t, day: day, days: days };
    schedCache = { prof: prof, key: key, v: v };
    return v;
  }
  P.schedule = schedule;
  /** "08:46", or "day 2 08:46" on a multi-day line, for profile sample i. */
  P.clockAtIndex = function (i) {
    var sc = schedule(); if (!sc || !sc.t[i]) return '';
    return (sc.days.length > 1 ? 'day ' + (sc.day[i] + 1) + ' ' : '') + clock(new Date(sc.t[i]));
  };

  var box = document.createElement('details'); box.id = 'day'; box.className = 'day fold';
  var slot = U.$('day-slot');
  if (slot) slot.appendChild(box); else { var statsEl = U.$('stats'); statsEl.parentNode.insertBefore(box, statsEl.nextSibling); }
  box.open = P.isOpen('day', true);
  box.innerHTML = '<summary>Start time &amp; daylight <span id="day-sum" class="fold-sum"></span></summary>' +
    '<div class="day-row"><label title="When you start walking: gives the clock time along the line, the finish time against sunset, and sun or shade along the way">Start ' +
    '<input id="start-at" type="datetime-local"></label><button id="start-now" class="icon-btn" title="Start now">now</button></div><div id="day-info"></div>' +
    '<details id="f-sun" class="sub"><summary>Sun &amp; shade <span id="sun-sum" class="fold-sum"></span></summary>' +
    '<label class="row" style="justify-content:flex-start;margin:2px 0" title="A band along the top of the elevation profile: sun, shade, twilight, dark"><input type="checkbox" id="sun-band"> Show on the profile</label>' +
    '<div id="sun-info"></div></details>';
  U.$('f-sun').open = P.isOpen('f-sun', false);
  U.$('sun-band').checked = saved.sunBand !== false;
  U.$('sun-band').onchange = function () { saved.sunBand = this.checked; P.persist(); P.redraw(); };
  var inp = U.$('start-at');
  inp.value = localInput(startDate());
  inp.addEventListener('change', function () { var d = new Date(inp.value); if (!isNaN(d)) { saved.startAt = d.toISOString(); P.persist(); update(); P.emit('startchange'); } });
  U.$('start-now').onclick = function () { var d = new Date(); d.setSeconds(0, 0); inp.value = localInput(d); saved.startAt = d.toISOString(); P.persist(); update(); P.emit('startchange'); };

  // ---------------- sun or shade along the line ----------------
  var CAT = { sun: ['In sun', '#fbc02d'], low: ['Low sun (under 10°)', '#ffe082'], trees: ['Tree shade (mapped forest)', '#558b2f'], shade: ['Terrain shade', '#78909c'],
    dusk: ['Twilight', '#7e57c2'], night: ['Dark', '#263238'] };

  // ---------------- forest and woodland from OpenStreetMap (tree shade) ----------------
  var forestCache = {};
  /** Forest/wood polygons around the bounding box: [{ b: [s,w,n,e], segs: [[lat,lng,lat,lng]...] }]; segments of all rings, even-odd. */
  function forests(s0, w0, n0, e0) {
    var key = [s0, w0, n0, e0].map(function (v) { return v.toFixed(3); }).join(',');
    if (forestCache[key]) return forestCache[key];
    if (!P.overpass) return Promise.resolve([]);
    var bb = '(' + key + ')';
    forestCache[key] = P.overpass('[out:json][timeout:40];(way["natural"="wood"]' + bb + ';way["landuse"="forest"]' + bb + ';relation["natural"="wood"]' + bb + ';relation["landuse"="forest"]' + bb + ';);out geom qt;', 45000)
      .then(function (js) {
        var polys = [];
        (js.elements || []).forEach(function (el) {
          var rings = el.type === 'way' ? [el.geometry || []] : (el.members || []).filter(function (m) { return m.type === 'way' && m.geometry; }).map(function (m) { return m.geometry; });
          var segs = [], b = [90, 180, -90, -180];
          rings.forEach(function (g) {
            for (var i = 0; i < g.length - 1; i++) {
              segs.push([g[i].lat, g[i].lon, g[i + 1].lat, g[i + 1].lon]);
              b[0] = Math.min(b[0], g[i].lat); b[2] = Math.max(b[2], g[i].lat); b[1] = Math.min(b[1], g[i].lon); b[3] = Math.max(b[3], g[i].lon);
            }
          });
          if (segs.length > 2) polys.push({ b: b, segs: segs });
        });
        return polys;
      }).catch(function () { delete forestCache[key]; return []; });
    return forestCache[key];
  }
  function inForest(q, polys) {
    for (var k = 0; k < polys.length; k++) {
      var pl = polys[k], b = pl.b;
      if (q[0] < b[0] || q[0] > b[2] || q[1] < b[1] || q[1] > b[3]) continue;
      var inside = false;
      for (var i = 0; i < pl.segs.length; i++) {
        var sg = pl.segs[i];
        if ((sg[0] > q[0]) !== (sg[2] > q[0]) && q[1] < (sg[3] - sg[1]) * (q[0] - sg[0]) / (sg[2] - sg[0]) + sg[1]) inside = !inside;
      }
      if (inside) return true;
    }
    return false;
  }
  var state = { prof: null, cats: null, key: '' };
  var kmLat = 110540;
  /** Is the sun hidden by terrain at q (height h0) for sun position s? Walks towards the sun over the elevation tiles. */
  function shaded(q, h0, s) {
    if (s.alt <= 0) return true;
    var tanA = Math.tan(s.alt * rad), az = s.az * rad, kLng = Math.cos(q[0] * rad) * 111320;
    var dy = Math.cos(az) / kmLat, dx = Math.sin(az) / kLng;
    for (var dd = 25; dd < 9000; dd = dd * 1.06 + 15) {
      var rayH = h0 + dd * tanA - dd * dd / 14700000;         // earth curvature with refraction (~ d^2 / 2R * 0.87)
      if (rayH > 3500) break;
      var t = P.elevation.at(q[0] + dy * dd, q[1] + dx * dd);
      if (!isNaN(t) && t > rayH) return true;
    }
    return false;
  }
  function analyse() {
    var prof = P.profile(), est = P.estimate();
    if (!prof || !est || prof.p.length < 2) { state = { prof: null, cats: null, key: '' }; renderInfo(); P.redraw(); return; }
    var sc = schedule(); if (!sc) return;
    var key = prof.d.length + ':' + prof.d[prof.d.length - 1] + ':' + sc.t[0] + ':' + sc.t[sc.t.length - 1] + ':' + sc.days.length;
    if (state.prof === prof && state.key === key) { renderInfo(); return; }
    // load the elevation tiles around the line (shadows can be cast from a few km away)
    var s0 = 90, w0 = 180, n0 = -90, e0 = -180;
    prof.p.forEach(function (q) { s0 = Math.min(s0, q[0]); n0 = Math.max(n0, q[0]); w0 = Math.min(w0, q[1]); e0 = Math.max(e0, q[1]); });
    var padLat = 6000 / kmLat, padLng = 6000 / (Math.cos(s0 * rad) * 111320), grid = [];
    for (var la = s0 - padLat; la <= n0 + padLat + 0.02; la += 0.02) for (var ln = w0 - padLng; ln <= e0 + padLng + 0.02; ln += 0.02) grid.push([la, ln]);
    var token = state.token = {};
    state.cats = null; state.prof = prof; renderInfo();
    var fpad = 0.002;
    Promise.all([P.elevation.load(grid.length > 900 ? prof.p.filter(function (_, i) { return i % 20 === 0; }) : grid), forests(s0 - fpad, w0 - fpad, n0 + fpad, e0 + fpad)]).then(function (res) {
      if (state.token !== token || prof !== P.profile()) return;
      var polys = res[1] || [];
      var n = prof.p.length, cats = new Array(n), step = 5, last = null;
      for (var i = 0; i < n; i++) {
        if (i % step && i !== n - 1 && last) { cats[i] = last; continue; }
        var t = new Date(sc.t[i]), q = prof.p[i], s = position(t, q[0], q[1]);
        var c = s.alt < -6 ? 'night' : s.alt < -0.833 ? 'dusk' : shaded(q, prof.e[i] + 2, s) ? 'shade' : polys.length && inForest(q, polys) ? 'trees' : s.alt < 10 ? 'low' : 'sun';
        cats[i] = last = c;
      }
      state.cats = cats; state.key = key; state.trees = polys.length > 0;
      renderInfo(); P.redraw();
      P.emit('sunshade', state);
    });
  }
  function renderInfo() {
    var el = U.$('day-info'), sunEl = U.$('sun-info'), prof = P.profile(), est = P.estimate();
    if (!prof || !est || prof.p.length < 2) { el.innerHTML = ''; sunEl.innerHTML = '<div class="hint">Draw or open a line.</div>'; U.$('day-sum').textContent = ''; U.$('sun-sum').textContent = ''; return; }
    var sc = schedule(), st = startDate(), multi = sc.days.length > 1, late = false, fin = sc.days[sc.days.length - 1].finish, warns = [];
    var html = '<table class="day-tab2"><tr><th>' + (multi ? 'Day' : '') + '</th><th>Date</th><th>Start</th><th>Finish</th><th>Sunset</th><th title="Daylight left at the finish">Spare</th></tr>';
    sc.days.forEach(function (dy, k) {
      var tt = dy.sun, ok = !isNaN(tt.sunset), spare = ok ? (tt.sunset - dy.finish) / 3600000 : NaN, early = ok && dy.start < tt.sunrise;
      if (ok && spare < 0) { late = true; warns.push((multi ? 'Day ' + (k + 1) + ': f' : 'F') + 'inishes ' + U.fmtTime(-spare) + ' after sunset (dark from about ' + clock(tt.dusk) + ')'); }
      if (early) warns.push((multi ? 'Day ' + (k + 1) + ': s' : 'S') + 'tarts ' + U.fmtTime((tt.sunrise - dy.start) / 3600000) + ' before sunrise (first light ' + clock(tt.dawn) + ')');
      html += '<tr class="' + (ok && spare < 0 ? 'dt-late' : early ? 'dt-early' : '') + '"><td><b>' + (multi ? k + 1 : '') + '</b></td>' +
        '<td>' + dy.start.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' }) + '</td>' +
        '<td>' + (k ? '<input type="time" class="day-start" data-k="' + k + '" value="' + clock(dy.start) + '" title="When you start walking on day ' + (k + 1) + '">' : clock(dy.start)) + '</td>' +
        '<td><b>' + clock(dy.finish) + '</b>' + (dy.finish.getDate() !== dy.start.getDate() ? '<sup title="next day">+1</sup>' : '') + '</td>' +
        '<td>' + (ok ? clock(tt.sunset) : '–') + '</td>' +
        '<td class="' + (ok && spare < 0 ? 'day-warn' : 'day-ok') + '">' + (ok ? (spare < 0 ? '−' : '') + U.fmtTime(Math.abs(spare)) : '') + '</td></tr>';
    });
    html += '</table>';
    if (warns.length) html += warns.map(function (w) { return '<div class="day-warn">⚠ ' + w + '</div>'; }).join('');
    if (multi) html += '<div class="hint">Days split at waypoints marked “end of day”. Change day ' + (sc.days.length > 2 ? '2+' : '2') + ' start times in the table.</div>';
    var sunHtml = '', sunSum = '';
    if (state.cats && state.prof === prof) {
      var hrs = {}, cats = state.cats;
      for (var i = 1; i < cats.length; i++) { var dh = (sc.t[i] - sc.t[i - 1]) / 3600000; if (dh > 0 && dh < 6) hrs[cats[i]] = (hrs[cats[i]] || 0) + dh; }
      sunHtml = '<div class="day-sun">' + Object.keys(CAT).filter(function (k) { return hrs[k] > 1 / 60; }).map(function (k) {
        return '<span><i style="background:' + CAT[k][1] + '"></i>' + CAT[k][0] + ' <b>' + U.fmtTime(hrs[k]) + '</b></span>'; }).join('') + '</div>' +
        '<div class="hint">Terrain shadows from the ~30 m terrain model' + (state.trees ? '; tree shade from forest and woodland mapped in OpenStreetMap' : '') + '.</div>';
      var shadeH = (hrs.shade || 0) + (hrs.trees || 0), sunH = (hrs.sun || 0) + (hrs.low || 0);
      sunSum = U.fmtTime(sunH) + ' sun' + (shadeH > 1 / 60 ? ' · ' + U.fmtTime(shadeH) + ' shade' : '');
    } else if (state.prof === prof) sunHtml = '<div class="hint">Working out sun and shade…</div>';
    el.innerHTML = html; sunEl.innerHTML = sunHtml;
    el.querySelectorAll('input.day-start').forEach(function (inp) {
      inp.onchange = function () {
        var dy = sc.days[+inp.dataset.k]; if (!dy || !dy.camp || !/^\d{1,2}:\d{2}$/.test(inp.value)) return;
        dy.camp.start = inp.value; P.saveLines(); P.emit('waypoints');
      };
      inp.addEventListener('keydown', function (e) { e.stopPropagation(); });
    });
    U.$('sun-sum').textContent = sunSum;
    U.$('day-sum').textContent = (multi ? sc.days.length + ' days · ' : 'start ' + clock(st) + ' · ') + 'finish ' + (multi ? 'day ' + sc.days.length + ' ' : '') + clock(fin) + (late ? ' · after dark!' : '');
  }
  var timer = null;
  function update() { clearTimeout(timer); timer = setTimeout(analyse, 400); renderInfo(); }
  P.on('profile', update);
  P.on('timecfg', update);

  // sun / shade band along the top of the profile, and the sunset spot
  P.chartLayers.push(function (ctx) {
    var s = '';
    if (saved.sunBand === false) return '';
    if (state.cats && state.prof === ctx.prof && ctx.mode !== 'location') {
      var cats = state.cats, n = Math.min(cats.length, ctx.n), y = ctx.top;
      for (var i = 1; i < n; i++) {
        var j = i; while (j + 1 < n && cats[j + 1] === cats[i]) j++;
        var x0 = ctx.X(ctx.ax[i - 1]), x1 = ctx.X(ctx.ax[j]);
        if (isFinite(x0) && isFinite(x1)) s += '<rect x="' + x0.toFixed(1) + '" y="' + y + '" width="' + Math.max(0.5, x1 - x0).toFixed(1) + '" height="5" fill="' + CAT[cats[i]][1] + '"><title>' +
          CAT[cats[i]][0] + ' · ' + U.fmtKm(ctx.prof.d[j] - ctx.prof.d[i - 1]) + '</title></rect>';
        i = j;
      }
    }
    // where along the line the sun sets (from the estimate)
    var sc = schedule();
    if (sc && ctx.mode !== 'location') sc.days.forEach(function (dy) {
      var tt = dy.sun;
      [['sunset', tt.sunset], ['sunrise', tt.sunrise]].forEach(function (pr) {
        if (isNaN(pr[1])) return;
        var ms = pr[1].getTime();
        if (ms <= sc.t[dy.i0] || ms >= sc.t[dy.i1 - 1]) return;
        var k = dy.i0; while (k < dy.i1 && sc.t[k] < ms) k++;
        var x = ctx.X(ctx.ax[k]);
        if (!isFinite(x)) return;
        s += '<line x1="' + x.toFixed(1) + '" x2="' + x.toFixed(1) + '" y1="' + ctx.top + '" y2="' + (ctx.top + ctx.h) + '" stroke="#e65100" stroke-dasharray="4 3"/>' +
          '<text x="' + (x + 3).toFixed(1) + '" y="' + (ctx.top + 16) + '" font-size="11" fill="#e65100">' + (pr[0] === 'sunset' ? '🌇 sunset ' : '🌅 sunrise ') + clock(pr[1]) + '</text>';
      });
    });
    return s;
  });
  P.sunState = function () { return state; };
  P.clockAt = function (h) { return clock(new Date(startDate().getTime() + h * 3600000)); };
  P.on('waypoints', update);
})();
