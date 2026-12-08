/* Print / PDF at a true scale: a frame on the map shows what will be printed; the PDF has the base map (redrawn at print
   resolution), the lines, waypoints and km markers, a UTM grid, a scale bar, north and magnetic declination. */
(function () {
  'use strict';
  var P = window.Planner; if (!P) return;
  var map = P.map, U = P.util, saved = P.saved;
  var PAPER = { a4: [297, 210], a3: [420, 297] }, MARGIN = 10, HEAD = 11, DPI = 200;
  if (!saved.print) saved.print = { scale: 25000, paper: 'a4', orient: 'landscape', grid: true, title: '' };
  var frame = null, panel = null;

  function printable() {
    var s = saved.print, pp = PAPER[s.paper], w = s.orient === 'landscape' ? pp[0] : pp[1], h = s.orient === 'landscape' ? pp[1] : pp[0];
    return { wmm: w - 2 * MARGIN, hmm: h - 2 * MARGIN - HEAD, pw: w, ph: h };
  }
  /** Ground extent of the print around the map centre: { bounds, wm, hm } (metres on the ground). */
  function extent() {
    var pr = printable(), c = map.getCenter(), sc = saved.print.scale;
    var wm = pr.wmm / 1000 * sc, hm = pr.hmm / 1000 * sc;
    var dLat = hm / 2 / 110540, dLng = wm / 2 / (Math.cos(c.lat * Math.PI / 180) * 111320);
    return { bounds: L.latLngBounds([c.lat - dLat, c.lng - dLng], [c.lat + dLat, c.lng + dLng]), wm: wm, hm: hm, c: c };
  }
  function showFrame() {
    var ex = extent();
    if (!frame) frame = L.rectangle(ex.bounds, { color: '#c2185b', weight: 2, dashArray: '8 6', fill: true, fillOpacity: 0.04, interactive: false }).addTo(map);
    else frame.setBounds(ex.bounds);
  }
  function hideFrame() { if (frame) { map.removeLayer(frame); frame = null; } }

  // ---------------- drawing ----------------
  /** Base maps from the layer menu: [{ name, layer }]. */
  function baseMaps() {
    var out = [];
    ((P.layerControl && P.layerControl._layers) || []).forEach(function (e) { if (!e.overlay && e.layer && e.layer.getTileUrl) out.push({ name: e.name, layer: e.layer }); });
    return out;
  }
  function chosenBase() {
    var want = saved.print.base, list = baseMaps();
    if (want === '(current)' || !want) return currentBase();
    var hit = list.filter(function (b) { return b.name === want; })[0];
    return hit ? hit.layer : currentBase();
  }
  /** URL of tile c (with c.z) from any tile layer, also one that is not on the map or shows another zoom right now. */
  function tileUrlAt(layer, c) {
    var oldZ = layer._tileZoom, oldMap = layer._map, oldCrs = layer._crs, oldRange = layer._globalTileRange;
    var nT = 256 * Math.pow(2, c.z) / layer.getTileSize().x;
    layer._tileZoom = c.z; if (!layer._map) layer._map = map; if (!layer._crs) layer._crs = map.options.crs;
    layer._globalTileRange = L.bounds([0, 0], [nT - 1, nT - 1]);      // for {-y} (TMS) tile rows at the print zoom
    if (layer.wmsParams && !layer.wmsParams.width) { var ts = layer.getTileSize(); layer.wmsParams.width = ts.x; layer.wmsParams.height = ts.y; }
    try { return layer.getTileUrl(c); } catch (e) { return null; }
    finally { layer._tileZoom = oldZ; layer._map = oldMap; layer._crs = oldCrs; layer._globalTileRange = oldRange; }
  }
  function currentBase() {
    var found = null;
    map.eachLayer(function (l) { if (!found && l instanceof L.TileLayer && l.options && l.getTileUrl && map.hasLayer(l) && l.getPane && l.getPane() === map.getPane('tilePane') && !l.options.overlay) found = found || l; });
    return found;
  }
  function loadImg(url) {
    return new Promise(function (res) {
      var im = new Image(); im.crossOrigin = 'anonymous';
      im.onload = function () { res(im); }; im.onerror = function () { res(null); };
      im.src = url;
    });
  }
  /** Draw the base map tiles into ctx for the mercator pixel box at zoom z scaled by k (canvas px per mercator px). */
  var onTile = null;      // progress callback (done, total)
  function drawTiles(ctx, layer, z, x0, y0, k, W, H) {
    var T = layer.getTileSize ? layer.getTileSize().x : 256, n = 256 * Math.pow(2, z) / T, jobs = [], done = 0, count = 0;
    var tx0 = Math.floor(x0 / T), ty0 = Math.floor(y0 / T), tx1 = Math.floor((x0 + W / k) / T), ty1 = Math.floor((y0 + H / k) / T);
    for (var ty = ty0; ty <= ty1; ty++) for (var tx = tx0; tx <= tx1; tx++) {
      if (ty < 0 || ty >= n) continue;
      (function (tx, ty) {
        var c = L.point(((tx % n) + n) % n, ty); c.z = z;
        var url = tileUrlAt(layer, c);
        count++;
        jobs.push(url ? loadImg(url).then(function (im) { done++; if (onTile) onTile(done, count); if (im) { try { ctx.drawImage(im, (tx * T - x0) * k, (ty * T - y0) * k, T * k + 0.5, T * k + 0.5); return 1; } catch (e) { return 0; } } return 0; }) : Promise.resolve(0));
      })(tx, ty);
    }
    return Promise.all(jobs).then(function (r) { var ok = r.filter(Boolean).length; return { ok: ok, total: r.length }; });
  }
  function render() {
    var pr = printable(), ex = extent(), sc = saved.print.scale;
    var W = Math.round(pr.wmm / 25.4 * DPI), H = Math.round(pr.hmm / 25.4 * DPI);
    var canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
    var ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
    // mercator zoom with about the print's resolution
    var lat = ex.c.lat, mPerPx = sc * 0.0254 / DPI, z = Math.log2(156543.03 * Math.cos(lat * Math.PI / 180) / mPerPx);
    var base = chosenBase(), maxN = base ? (base.options.maxNativeZoom || base.options.maxZoom || 18) : 19;
    var zi = Math.max(1, Math.min(maxN, Math.round(z))), nw = map.project(ex.bounds.getNorthWest(), zi), se = map.project(ex.bounds.getSouthEast(), zi);
    var k = W / (se.x - nw.x);
    var toPx = function (q) { var p = map.project(L.latLng(q[0], q[1]), zi); return [(p.x - nw.x) * k, (p.y - nw.y) * k]; };
    var osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxNativeZoom: 19 });
    osm._map = map;
    var note = '';
    var tiles = base ? drawTiles(ctx, base, zi, nw.x, nw.y, k, W, H) : Promise.resolve({ ok: 0, total: 1 });
    return tiles.then(function (r) {
      if (r.ok >= r.total * 0.7) return;
      note = 'The chosen map cannot be printed (its server does not allow it); OpenStreetMap used instead.';
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
      var z2 = Math.min(19, zi), nw2 = map.project(ex.bounds.getNorthWest(), z2), se2 = map.project(ex.bounds.getSouthEast(), z2);
      return drawTiles(ctx, osm, z2, nw2.x, nw2.y, W / (se2.x - nw2.x), W, H);
    }).then(function () {
      var px = DPI / 25.4;     // canvas px per mm
      // UTM grid
      if (saved.print.grid && window.Coords) {
        var cu = Coords.toUTM(lat, ex.c.lng), step = sc <= 25000 ? 1000 : 2000;
        var corners = [ex.bounds.getSouthWest(), ex.bounds.getNorthEast(), ex.bounds.getNorthWest(), ex.bounds.getSouthEast()].map(function (p) { return Coords.toUTM(p.lat, p.lng, cu.zone); });
        var e0 = Math.floor(Math.min.apply(null, corners.map(function (u) { return u.E; })) / step) * step, e1 = Math.max.apply(null, corners.map(function (u) { return u.E; }));
        var n0 = Math.floor(Math.min.apply(null, corners.map(function (u) { return u.N; })) / step) * step, n1 = Math.max.apply(null, corners.map(function (u) { return u.N; }));
        ctx.strokeStyle = 'rgba(0,60,160,0.55)'; ctx.lineWidth = 0.25 * px; ctx.fillStyle = 'rgba(0,50,140,0.9)'; ctx.font = (2.6 * px) + 'px sans-serif';
        var line = function (pts) { ctx.beginPath(); pts.forEach(function (q, i) { var p = toPx(q); if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); }); ctx.stroke(); };
        for (var e = e0; e <= e1; e += step) {
          var ptsE = []; for (var nn = n0 - step; nn <= n1 + step; nn += step / 4) ptsE.push(Coords.fromUTM(cu.zone, cu.south, e, nn));
          line(ptsE);
          var lp = toPx(Coords.fromUTM(cu.zone, cu.south, e, (n0 + n1) / 2)); if (lp[0] > 10 && lp[0] < W - 40) { ctx.fillText(String(Math.round(e / 1000)), lp[0] + 3, 3.5 * px); ctx.fillText(String(Math.round(e / 1000)), lp[0] + 3, H - 1.5 * px); }
        }
        for (var nq = n0; nq <= n1; nq += step) {
          var ptsN = []; for (var ee = e0 - step; ee <= e1 + step; ee += step / 4) ptsN.push(Coords.fromUTM(cu.zone, cu.south, ee, nq));
          line(ptsN);
          var lq = toPx(Coords.fromUTM(cu.zone, cu.south, (e0 + e1) / 2, nq)); if (lq[1] > 6 * px && lq[1] < H - 4 * px) { ctx.fillText(String(Math.round(nq / 1000)), 1.5 * px, lq[1] - 1.5); ctx.fillText(String(Math.round(nq / 1000)), W - 9 * px, lq[1] - 1.5); }
        }
        note = (note ? note + ' ' : '') + 'Grid: UTM zone ' + cu.zone + (cu.south ? 'S' : 'N') + ' (WGS84), ' + step / 1000 + ' km squares, labels in km.';
      }
      // lines: the visible ones, the edited one on top
      var al = P.activeLine();
      P.allLines().slice().reverse().forEach(function (l) {
        var isA = al && l.id === al.id, pts = isA ? P.points() : l.pts;
        if (!l.visible || !pts || pts.length < 2) return;
        ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = (isA ? 1.6 : 1.1) * px; ctx.lineJoin = ctx.lineCap = 'round';
        ctx.beginPath(); pts.forEach(function (q, i) { var p = toPx(q); if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); }); ctx.stroke();
        ctx.strokeStyle = isA ? '#c2185b' : (l.color || '#1565c0'); ctx.lineWidth = (isA ? 0.9 : 0.6) * px; ctx.stroke();
        (l.wpts || []).forEach(function (w) {
          var p = toPx([w.lat, w.lng]); if (p[0] < 0 || p[1] < 0 || p[0] > W || p[1] > H) return;
          ctx.fillStyle = '#fff'; ctx.strokeStyle = '#6a1b9a'; ctx.lineWidth = 0.35 * px;
          ctx.beginPath(); ctx.arc(p[0], p[1], 1.6 * px, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
          if (w.name) { ctx.font = 'bold ' + (2.6 * px) + 'px sans-serif'; ctx.lineWidth = 0.8 * px; ctx.strokeStyle = '#fff'; ctx.strokeText(w.name, p[0] + 2.3 * px, p[1] + 1 * px); ctx.fillStyle = '#4a148c'; ctx.fillText(w.name, p[0] + 2.3 * px, p[1] + 1 * px); }
        });
      });
      // km markers on the edited line
      var prof = P.profile();
      if (prof && prof.d.length > 1) {
        var i = 0, total = prof.d[prof.d.length - 1], every = sc <= 25000 ? 1000 : 2000;
        ctx.font = 'bold ' + (2.2 * px) + 'px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        for (var km = every; km < total; km += every) {
          while (i < prof.d.length - 1 && prof.d[i] < km) i++;
          var p = toPx(prof.p[i]); if (p[0] < 0 || p[1] < 0 || p[0] > W || p[1] > H) continue;
          ctx.fillStyle = '#fff'; ctx.strokeStyle = '#222'; ctx.lineWidth = 0.25 * px; ctx.beginPath(); ctx.arc(p[0], p[1], 1.7 * px, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
          ctx.fillStyle = '#222'; ctx.fillText(String(Math.round(km / 1000)), p[0], p[1] + 0.2 * px);
        }
        ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';
      }
      // scale bar (bottom left) and north arrow (top right)
      var barM = sc <= 15000 ? 500 : sc <= 30000 ? 1000 : 2000, barPx = barM / sc * 1000 * px, bx = 6 * px, by = H - 6 * px;
      ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.fillRect(bx - 2 * px, by - 6 * px, barPx + 16 * px, 9 * px);
      for (var s = 0; s < 4; s++) { ctx.fillStyle = s % 2 ? '#fff' : '#222'; ctx.fillRect(bx + s * barPx / 4, by - 1.2 * px, barPx / 4, 1.2 * px); }
      ctx.strokeStyle = '#222'; ctx.lineWidth = 0.2 * px; ctx.strokeRect(bx, by - 1.2 * px, barPx, 1.2 * px);
      ctx.fillStyle = '#222'; ctx.font = (2.4 * px) + 'px sans-serif';
      ctx.fillText('0', bx - 0.6 * px, by - 2 * px); ctx.fillText(barM >= 1000 ? barM / 1000 + ' km' : barM + ' m', bx + barPx - 2 * px, by - 2 * px);
      var nx = W - 8 * px, ny = 8 * px;
      ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.beginPath(); ctx.arc(nx, ny + 1 * px, 5 * px, 0, 2 * Math.PI); ctx.fill();
      ctx.fillStyle = '#222'; ctx.beginPath(); ctx.moveTo(nx, ny - 3.5 * px); ctx.lineTo(nx + 2 * px, ny + 2.5 * px); ctx.lineTo(nx, ny + 1.2 * px); ctx.lineTo(nx - 2 * px, ny + 2.5 * px); ctx.closePath(); ctx.fill();
      ctx.font = 'bold ' + (2.4 * px) + 'px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('N', nx, ny + 5.5 * px); ctx.textAlign = 'start';
      return { canvas: canvas, note: note, ex: ex };
    });
  }
  function loadPdfLib() {
    if (window.jspdf) return Promise.resolve();
    return new Promise(function (res, rej) { var s = document.createElement('script'); s.src = 'https://unpkg.com/jspdf@2.5.1/dist/jspdf.umd.min.js'; s.onload = res; s.onerror = function () { rej(new Error('could not load the PDF library')); }; document.head.appendChild(s); });
  }
  function makePdf(btn) {
    btn.disabled = true; btn.textContent = 'Drawing the map…';
    onTile = function (d, t) { btn.textContent = 'Loading map tiles ' + d + ' / ' + t + '…'; };
    Promise.all([render(), loadPdfLib()]).then(function (res) {
      var r = res[0], pr = printable(), s = saved.print, al = P.activeLine();
      var doc = new window.jspdf.jsPDF({ orientation: s.orient, unit: 'mm', format: s.paper });
      var title = s.title || (al && al.name) || 'Route';
      doc.setFontSize(13); doc.text(title, MARGIN, MARGIN + 5);
      doc.setFontSize(8.5);
      var c = r.ex.c, dec = window.WMM ? WMM.declination(c.lat, c.lng, 0, WMM.year()) : null;
      doc.text('Scale 1:' + s.scale.toLocaleString('en').replace(/,/g, ' ') + ' (print at 100%, no "fit to page")' + (dec !== null ? '  ·  Magnetic declination ' + Math.abs(dec).toFixed(1) + '° ' + (dec < 0 ? 'W' : 'E') + ' (' + new Date().getFullYear() + ')' : '') +
        '  ·  ' + new Date().toLocaleDateString(), MARGIN, MARGIN + 9.5);
      doc.addImage(r.canvas.toDataURL('image/jpeg', 0.88), 'JPEG', MARGIN, MARGIN + HEAD, pr.wmm, pr.hmm);
      doc.setDrawColor(60); doc.setLineWidth(0.3); doc.rect(MARGIN, MARGIN + HEAD, pr.wmm, pr.hmm);
      doc.setFontSize(6.5); doc.setTextColor(90);
      var bn = s.base && s.base !== '(current)' ? s.base : 'the base map';
      doc.text(('Map: ' + bn + ' · data © OpenStreetMap contributors' + (/OpenTopoMap/.test(bn) ? ', SRTM; style © OpenTopoMap (CC-BY-SA)' : '') + '. ' + (r.note || '')).slice(0, 300), MARGIN, pr.ph - MARGIN + 4, { maxWidth: pr.wmm });
      doc.save(title.replace(/[^\w\- .]+/g, '_') + ' 1-' + s.scale + '.pdf');
      btn.disabled = false; btn.textContent = 'Download PDF';
    }).catch(function (err) { btn.disabled = false; btn.textContent = 'Download PDF'; P.toast('Could not make the PDF: ' + err.message, 6000); });
  }

  // ---------------- the panel ----------------
  function open() {
    if (!panel) {
      panel = document.createElement('div'); panel.id = 'print-panel'; document.getElementById('main').appendChild(panel);
      L.DomEvent.disableClickPropagation(panel); L.DomEvent.disableScrollPropagation(panel);
    }
    var s = saved.print;
    panel.innerHTML = '<button class="icon-btn wx-x" title="Close">✕</button><div class="wx-head"><b>Print / PDF</b> <span class="hint">move the map to place the frame</span></div>' +
      '<label class="row">Scale <select id="pr-scale">' + [10000, 15000, 25000, 50000].map(function (v) { return '<option value="' + v + '"' + (v === s.scale ? ' selected' : '') + '>1:' + v.toLocaleString('en').replace(/,/g, ' ') + '</option>'; }).join('') + '</select></label>' +
      '<label class="row">Paper <select id="pr-paper"><option value="a4">A4</option><option value="a3">A3</option></select> <select id="pr-orient"><option value="landscape">landscape</option><option value="portrait">portrait</option></select></label>' +
      '<label class="row">Map <select id="pr-base"><option value="(current)">the map on screen</option>' +
        baseMaps().map(function (b) { return '<option>' + U.escapeXml(b.name) + '</option>'; }).join('') + '</select></label>' +
      '<label class="row">Title <input type="text" id="pr-title" placeholder="(the line\'s name)" value="' + U.escapeXml(s.title || '') + '"></label>' +
      '<label class="row" style="justify-content:flex-start"><input type="checkbox" id="pr-grid"' + (s.grid ? ' checked' : '') + '> UTM grid</label>' +
      '<div id="pr-info" class="hint"></div><div class="btns"><button id="pr-go"><b>Download PDF</b></button><button id="pr-fit" title="Centre the frame on the line">Centre on the line</button></div>' +
      '<p class="hint">OpenTopoMap (contours) suits printed hiking maps. Print the PDF at 100% (actual size) to keep the scale.</p>';
    panel.hidden = false;
    U.$('pr-paper').value = s.paper; U.$('pr-orient').value = s.orient;
    if (!s.base) s.base = baseMaps().some(function (b) { return /OpenTopoMap/.test(b.name); }) ? baseMaps().filter(function (b) { return /OpenTopoMap/.test(b.name); })[0].name : '(current)';
    U.$('pr-base').value = s.base;
    var upd = function () {
      s.base = U.$('pr-base').value;
      s.scale = +U.$('pr-scale').value; s.paper = U.$('pr-paper').value; s.orient = U.$('pr-orient').value; s.grid = U.$('pr-grid').checked; s.title = U.$('pr-title').value;
      P.persist(); showFrame();
      var ex = extent(); U.$('pr-info').textContent = 'Covers ' + (ex.wm / 1000).toFixed(1) + ' × ' + (ex.hm / 1000).toFixed(1) + ' km on the ground.';
    };
    ['pr-scale', 'pr-paper', 'pr-orient', 'pr-grid', 'pr-base'].forEach(function (id) { U.$(id).onchange = upd; });
    U.$('pr-title').oninput = upd; U.$('pr-title').addEventListener('keydown', function (e) { e.stopPropagation(); });
    U.$('pr-go').onclick = function () { makePdf(this); };
    U.$('pr-fit').onclick = function () { var pts = P.points(); if (pts.length > 1) map.panTo(L.latLngBounds(pts).getCenter()); };
    panel.querySelector('.wx-x').onclick = function () { panel.hidden = true; hideFrame(); map.off('move', showFrame); };
    map.on('move', showFrame);
    upd();
  }
  P.print = { open: open, render: render };
  // in the ⋯ line tools menu, and the right-click menu
  P.menuItems.push(function () { return [{ label: 'Print / PDF map at scale…', icon: '🖨', action: open }]; });
  var more = document.getElementById('more-tools');
  if (more) more.addEventListener('click', function () {
    setTimeout(function () {
      var menu = document.querySelector('.ctx-menu:not([hidden]), #ctx-menu:not([hidden])'); if (!menu) return;
      var b = document.createElement('button'); b.innerHTML = '<span class="cm-ic">🖨</span><span class="cm-l">Print / PDF map at scale…</span>';
      b.onclick = function () { menu.hidden = true; open(); };
      menu.appendChild(document.createElement('hr')); menu.appendChild(b);
    }, 0);
  });
})();
