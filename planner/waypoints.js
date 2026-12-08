/* Waypoints on lines (name, type, note), shown on the map and the profile, exported with the GPX; and multi-day
   stages: a waypoint marked "end of day" (camps, huts) splits the line into days with their own distance, climb and time. */
(function () {
  'use strict';
  var P = window.Planner; if (!P) return;
  var map = P.map, U = P.util, esc = U.escapeXml;

  var TYPES = { note: ['📍', 'Waypoint'], camp: ['⛺', 'Camp'], hut: ['🏠', 'Hut'], water: ['💧', 'Water'], summit: ['▲', 'Summit'],
    view: ['👁', 'Viewpoint'], danger: ['⚠', 'Danger / crux'], parking: ['🅿', 'Parking / start'] };
  var FROM_POI = { water: 'water', hut: 'hut', camp: 'camp', peak: 'summit', view: 'view', park: 'parking', camp_site: 'camp', alpine_hut: 'hut', wilderness_hut: 'hut', spring: 'water' };
  var NEAR = 250;       // metres: waypoints this close to the line are placed along it (profile, days)

  function wpts() { var al = P.activeLine(); if (!al) return []; if (!al.wpts) al.wpts = []; return al.wpts; }
  var selfEmit = false;
  function save() { P.saveLines(); selfEmit = true; P.emit('waypoints'); selfEmit = false; }

  // ---------------- along the line ----------------
  /** For each waypoint of the active line: the nearest profile sample (index) if within NEAR metres. */
  function placed() {
    var prof = P.profile(), out = [];
    wpts().forEach(function (w) {
      var best = -1, bd = Infinity;
      if (prof) for (var i = 0; i < prof.p.length; i += 1) { var d = U.dist(prof.p[i], [w.lat, w.lng]); if (d < bd) { bd = d; best = i; } }
      out.push({ w: w, i: bd <= NEAR ? best : -1, off: bd });
    });
    out.sort(function (a, b) { return (a.i < 0 ? 1e9 : a.i) - (b.i < 0 ? 1e9 : b.i); });
    return out;
  }
  /** Days: split at waypoints marked "end of day" along the line. */
  function days(pl) {
    var prof = P.profile(); if (!prof) return [];
    var cuts = pl.filter(function (p) { return p.i > 0 && p.i < prof.d.length - 1 && p.w.sleep; }).map(function (p) { return p; });
    if (!cuts.length) return [];
    var out = [], from = { i: 0, name: 'Start' };
    cuts.concat([{ i: prof.d.length - 1, w: { name: 'Finish' }, end: true }]).forEach(function (c) {
      if (c.i <= from.i) return;
      var st = P.sectionStats(from.i, c.i);
      out.push({ i0: from.i, i1: c.i, from: from.name, to: c.w.name || TYPES[c.w.type || 'note'][1], st: st, time: st.time + (P.timeCfg().stops || 0) / 60 });
      from = { i: c.i, name: c.w.name || TYPES[c.w.type || 'note'][1] };
    });
    return out;
  }
  /** Clock time at profile sample i (from the shared day-by-day schedule in sun.js). */
  function clockAt(i) { var t = P.clockAtIndex ? P.clockAtIndex(i) : ''; return t ? { text: t } : null; }

  // ---------------- map markers and the editor ----------------
  var layer = L.layerGroup().addTo(map);
  function icon(w, active) {
    var t = TYPES[w.type] || TYPES.note;
    return L.divIcon({ className: 'wpt' + (active ? '' : ' wpt-other') + (w.sleep ? ' wpt-sleep' : ''), iconSize: [24, 24], iconAnchor: [12, 24], popupAnchor: [0, -22],
      html: '<b><span>' + t[0] + '</span></b>' + (w.name && map.getZoom() >= 13 ? '<span class="wpt-lab">' + esc(w.name) + '</span>' : '') });
  }
  var rendering = false;
  function render() {
    rendering = true;
    layer.clearLayers();
    var al = P.activeLine();
    P.allLines().forEach(function (l) {
      if (!l.wpts || !l.wpts.length) return;
      var active = al && l.id === al.id;
      if (!active && !l.visible) return;
      l.wpts.forEach(function (w) {
        var m = L.marker([w.lat, w.lng], { icon: icon(w, active), draggable: active, keyboard: false, riseOnHover: true, zIndexOffset: active ? 500 : 0 }).addTo(layer);
        if (active) {
          m.bindPopup(function () { return editorHtml(w); }, { maxWidth: 290, minWidth: 240 });
          m.on('popupopen', function (e) { wireEditor(e.popup, w, m); });
          m.on('dragend', function () { var ll = m.getLatLng(); w.lat = ll.lat; w.lng = ll.lng; save(); renderPanel(); P.redraw(); });
        } else m.bindTooltip(esc(w.name || TYPES[w.type || 'note'][1]) + ' <span class="hint">(' + esc(l.name) + ')</span>');
      });
    });
    renderPanel();
    rendering = false;
  }
  function editorHtml(w) {
    return '<div class="wpt-ed"><input class="we-name" type="text" placeholder="Name" value="' + esc(w.name || '') + '">' +
      '<div class="row"><select class="we-type">' + Object.keys(TYPES).map(function (k) { return '<option value="' + k + '"' + (w.type === k ? ' selected' : '') + '>' + TYPES[k][0] + ' ' + TYPES[k][1] + '</option>'; }).join('') + '</select>' +
      '<label title="Split the line into days here (overnight stop)"><input type="checkbox" class="we-sleep"' + (w.sleep ? ' checked' : '') + '> end of day</label></div>' +
      '<div class="row we-start-row"' + (w.sleep ? '' : ' hidden') + '><label title="When you start walking the next morning">Next day starts <input type="time" class="we-start" value="' + esc(w.start || (P.startDate ? (function (d) { return (d.getHours() < 10 ? '0' : '') + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes(); })(P.startDate()) : '07:00')) + '"></label></div>' +
      '<textarea class="we-note" rows="2" placeholder="Notes">' + esc(w.note || '') + '</textarea>' +
      '<div class="hint we-info"></div>' +
      '<div class="btns">' + (P.weather ? '<button data-a="wx">☁ Weather</button>' : '') + '<button data-a="route">🧭 Route here</button><button data-a="del">✕ Delete</button></div></div>';
  }
  function wireEditor(pop, w, m) {
    var el = pop.getElement(); if (!el) return;
    var nm = el.querySelector('.we-name'), ty = el.querySelector('.we-type'), sl = el.querySelector('.we-sleep'), nt = el.querySelector('.we-note'), ws = el.querySelector('.we-start');
    var t = null, commit = function (redraw) {
      w.name = nm.value.trim(); w.type = ty.value; w.sleep = sl.checked; w.note = nt.value;
      if (ws && ws.dataset.touched && /^\d{1,2}:\d{2}$/.test(ws.value)) w.start = ws.value;
      el.querySelector('.we-start-row').hidden = !sl.checked;
      clearTimeout(t); t = setTimeout(function () { save(); renderPanel(); P.redraw(); if (redraw) m.setIcon(icon(w, true)); }, 300);
    };
    nm.oninput = function () { commit(true); }; nt.oninput = function () { commit(false); };
    ty.onchange = function () { if (ty.value === 'camp' || ty.value === 'hut') sl.checked = true; commit(true); };
    sl.onchange = function () { commit(true); };
    if (ws) ws.onchange = function () { ws.dataset.touched = '1'; commit(false); };
    nm.addEventListener('keydown', function (e) { e.stopPropagation(); if (e.key === 'Enter') map.closePopup(); });
    nt.addEventListener('keydown', function (e) { e.stopPropagation(); });
    var pl = placed().filter(function (p) { return p.w === w; })[0], prof = P.profile(), info = el.querySelector('.we-info');
    P.elevation.load([[w.lat, w.lng]]).then(function () {
      var e = P.elevation.at(w.lat, w.lng), s = isNaN(e) ? '' : Math.round(e) + ' m';
      if (pl && pl.i >= 0 && prof) { var c = clockAt(pl.i, days(placed())); s += ' · km ' + (prof.d[pl.i] / 1000).toFixed(2) + (c ? ' · ~' + c.text : ''); }
      else if (pl) s += ' · ' + U.fmtKm(pl.off) + ' from the line';
      info.textContent = s;
    });
    el.querySelectorAll('button[data-a]').forEach(function (b) {
      b.onclick = function () {
        var a = b.dataset.a;
        if (a === 'del') { var L0 = wpts(), k = L0.indexOf(w); if (k >= 0) L0.splice(k, 1); save(); map.closePopup(); render(); P.redraw(); }
        else if (a === 'wx') { map.closePopup(); P.weather([w.lat, w.lng], w.name || 'Waypoint'); }
        else if (a === 'route') { map.closePopup(); P.routeTo([w.lat, w.lng]); }
      };
    });
    setTimeout(function () { if (!w.name) nm.focus(); }, 50);
  }
  /** Add a waypoint to the line being edited; opens its editor. */
  P.addWaypoint = function (q, name, kind) {
    var al = P.activeLine(); if (!al) { P.toast('Open or start a line first.', 3000); return; }
    var type = FROM_POI[kind] || (TYPES[kind] ? kind : 'note');
    var w = { id: Math.random().toString(36).slice(2, 9), lat: q[0], lng: q[1], name: name || '', type: type, note: '', sleep: type === 'camp' || type === 'hut' };
    wpts().push(w); save(); render(); P.redraw();
    layer.eachLayer(function (m) { var ll = m.getLatLng(); if (ll.lat === w.lat && ll.lng === w.lng && m.openPopup) m.openPopup(); });
  };
  P.menuItems.push(function (ll) { return [{ label: 'Add a waypoint here', icon: '📍', action: function () { P.addWaypoint([ll.lat, ll.lng]); } }]; });
  P.pointMenuItems.push(function (p) { return [{ label: 'Add a waypoint at this point', icon: '📍', action: function () { P.addWaypoint([p[0], p[1]]); } }]; });

  // ---------------- sidebar: list and days ----------------
  var box = document.createElement('details'); box.id = 'f-wpts'; box.className = 'fold';
  var ws = U.$('ways-slot'); if (ws) ws.parentNode.insertBefore(box, ws); else U.$('sec-plan').appendChild(box);
  box.open = P.isOpen('f-wpts', false);
  function renderPanel() {
    var pl = placed(), dl = days(pl), prof = P.profile();
    var html = '<summary>Waypoints &amp; days <span class="fold-sum">' + (pl.length ? pl.length + ' waypoint' + (pl.length > 1 ? 's' : '') : '') + (dl.length ? ' · ' + dl.length + ' days' : '') + '</span></summary>';
    if (!pl.length) html += '<p class="hint">Right-click the map (or a point of the line) and choose “Add a waypoint here”, or use the 📍 button on search results and points of interest. Mark camps or huts as “end of day” to plan several days.</p>';
    else {
      html += '<table class="wpt-tab">' + pl.map(function (p, k) {
        var t = TYPES[p.w.type] || TYPES.note, c = p.i >= 0 && prof ? clockAt(p.i, dl) : null;
        return '<tr data-k="' + k + '"><td>' + t[0] + '</td><td class="wn">' + esc(p.w.name || t[1]) + (p.w.sleep ? ' <span class="hint">· end of day</span>' : '') + '</td>' +
          '<td class="hint">' + (p.i >= 0 && prof ? (prof.d[p.i] / 1000).toFixed(1) + ' km' : 'off line') + '</td><td class="hint">' + (c ? c.text : '') + '</td></tr>';
      }).join('') + '</table>';
    }
    if (dl.length) {
      html += '<table class="day-tab"><tr><th>Day</th><th>km</th><th>↑</th><th>↓</th><th>Time</th></tr>' + dl.map(function (d, k) {
        return '<tr title="' + esc(d.from + ' → ' + d.to) + '"><td><b>' + (k + 1) + '</b> <span class="hint">→ ' + esc(d.to) + '</span></td><td>' + (d.st.len / 1000).toFixed(1) + '</td><td>' + Math.round(d.st.up) +
          '</td><td>' + Math.round(d.st.down) + '</td><td>' + U.fmtTime(d.time) + '</td></tr>';
      }).join('') + '</table><p class="hint">Each day starts at the start time; long stops count once a day.</p>';
    }
    box.innerHTML = html;
    box.querySelectorAll('tr[data-k]').forEach(function (tr) {
      tr.onclick = function () { var w = pl[+tr.dataset.k].w; map.setView([w.lat, w.lng], Math.max(map.getZoom(), 15)); layer.eachLayer(function (m) { var ll = m.getLatLng(); if (ll.lat === w.lat && ll.lng === w.lng && m.openPopup) m.openPopup(); }); };
    });
  }
  // on the profile: icons, and day boundaries
  P.chartLayers.push(function (ctx) {
    if (ctx.mode === 'location') return '';
    var s = '', pl = placed();
    pl.forEach(function (p) {
      if (p.i < 0 || p.i >= ctx.n) return;
      var x = ctx.X(ctx.ax[p.i]); if (!isFinite(x)) return;
      var t = TYPES[p.w.type] || TYPES.note;
      s += '<line x1="' + x.toFixed(1) + '" x2="' + x.toFixed(1) + '" y1="' + (ctx.top + 8) + '" y2="' + (ctx.top + ctx.h) + '" stroke="' + (p.w.sleep ? '#c2185b' : '#555') + '" stroke-opacity="' + (p.w.sleep ? 0.8 : 0.35) + '"' + (p.w.sleep ? ' stroke-width="1.5"' : ' stroke-dasharray="2 3"') + '/>' +
        '<text x="' + x.toFixed(1) + '" y="' + (ctx.top + 22) + '" font-size="13" text-anchor="middle"><title>' + esc(p.w.name || t[1]) + '</title>' + t[0] + '</text>';
    });
    return s;
  });
  P.on('profile', render);
  P.on('lines', render);
  P.on('waypoints', function () { if (selfEmit) renderPanel(); else if (!rendering) render(); });
  P.on('timecfg', renderPanel);
  P.on('startchange', renderPanel);
  map.on('zoomend', render);
  render();
  P.waypoints = { placed: placed, days: days, TYPES: TYPES };
})();
