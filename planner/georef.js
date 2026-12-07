/* Georeference scanned paper maps (e.g. Slingsby) in the browser.
   Images and control points are kept in this browser's IndexedDB only. */
(function () {
  'use strict';
  var P = window.Planner, map = P.map;
  var $ = function (id) { return document.getElementById(id); };
  var CRS = L.CRS.EPSG3857;

  // ---------------- storage ----------------
  var dbp = new Promise(function (resolve, reject) {
    var req = indexedDB.open('planner-maps', 1);
    req.onupgradeneeded = function () { req.result.createObjectStore('maps', { keyPath: 'id' }); };
    req.onsuccess = function () { resolve(req.result); };
    req.onerror = function () { reject(req.error); };
  });
  function tx(mode, fn) {
    return dbp.then(function (db) {
      return new Promise(function (resolve, reject) {
        var t = db.transaction('maps', mode), st = t.objectStore('maps'), out = fn(st);
        t.oncomplete = function () { resolve(out && out.result !== undefined ? out.result : out); };
        t.onerror = function () { reject(t.error); };
      });
    });
  }
  function save(rec) {
    var clean = { id: rec.id, name: rec.name, kind: rec.kind || 'image', blob: rec.blob, side: rec.side || null, w: rec.w, h: rec.h,
                  gcps: rec.gcps || [], opacity: rec.opacity, visible: rec.visible };
    return tx('readwrite', function (st) { st.put(clean); }).catch(function (e) { P.toast('Could not save map: ' + e.message, 6000); });
  }

  var maps = [];   // records + runtime fields (url, overlay)

  // ---------------- transform ----------------
  /** Least-squares fit from image pixels (u,v) to Web Mercator metres (X,Y).
      2 points: similarity (shift, scale, rotation). 3+ points: affine. */
  function fit(gcps) {
    var n = gcps.length; if (n < 2) return null;
    var P2 = gcps.map(function (g) { var p = CRS.project(L.latLng(g.lat, g.lng)); return { u: g.u, v: g.v, X: p.x, Y: p.y }; });
    var mu = 0, mv = 0, mX = 0, mY = 0;
    P2.forEach(function (p) { mu += p.u / n; mv += p.v / n; mX += p.X / n; mY += p.Y / n; });
    var c = P2.map(function (p) { return { u: p.u - mu, v: p.v - mv, X: p.X - mX, Y: p.Y - mY }; });
    var A, B, D, E;
    if (n === 2) {
      // complex fit z = a * w, with w = u - i v (image y points down)
      var sr = 0, si = 0, sw = 0;
      c.forEach(function (p) { sr += p.X * p.u - p.Y * p.v; si += p.Y * p.u + p.X * p.v; sw += p.u * p.u + p.v * p.v; });
      if (!sw) return null;
      var ar = sr / sw, ai = si / sw;
      A = ar; B = ai; D = ai; E = -ar;
    } else {
      var suu = 0, suv = 0, svv = 0, suX = 0, svX = 0, suY = 0, svY = 0;
      c.forEach(function (p) { suu += p.u * p.u; suv += p.u * p.v; svv += p.v * p.v; suX += p.u * p.X; svX += p.v * p.X; suY += p.u * p.Y; svY += p.v * p.Y; });
      var det = suu * svv - suv * suv;
      if (Math.abs(det) < 1e-9 * (suu * svv || 1)) return null;   // points in a line
      A = (suX * svv - svX * suv) / det; B = (svX * suu - suX * suv) / det;
      D = (suY * svv - svY * suv) / det; E = (svY * suu - suY * suv) / det;
    }
    var C = mX - A * mu - B * mv, F = mY - D * mu - E * mv;
    var T = function (u, v) { return CRS.unproject(L.point(A * u + B * v + C, D * u + E * v + F)); };
    // residuals in ground metres (Mercator metres x cos(lat))
    var errs = P2.map(function (p, i) {
      var dx = A * p.u + B * p.v + C - p.X, dy = D * p.u + E * p.v + F - p.Y;
      return Math.sqrt(dx * dx + dy * dy) * Math.cos(gcps[i].lat * Math.PI / 180);
    });
    var rms = Math.sqrt(errs.reduce(function (s, e) { return s + e * e; }, 0) / n);
    return { T: T, errs: errs, rms: rms, kind: n === 2 ? 'similarity' : 'affine' };
  }

  function updateOverlay(rec) {
    if (rec.kind === 'raster') {
      if (!rec.layer) return;
      rec.layer.setOpacity(rec.opacity);
      if (rec.visible && !map.hasLayer(rec.layer)) { rec.layer.addTo(map); prepareLayer(rec); }
      if (!rec.visible && map.hasLayer(rec.layer)) map.removeLayer(rec.layer);
      return;
    }
    var f = fit(rec.gcps);
    rec.fit = f;
    if (!f) { if (rec.overlay) { map.removeLayer(rec.overlay); rec.overlay = null; } return; }
    var tl = f.T(0, 0), tr = f.T(rec.w, 0), bl = f.T(0, rec.h);
    if (!rec.overlay) {
      rec.overlay = L.imageOverlay.rotated(rec.url, tl, tr, bl, { opacity: rec.opacity, interactive: false, pane: 'georefPane' });
    } else rec.overlay.reposition(tl, tr, bl);
    if (rec.visible && !map.hasLayer(rec.overlay)) rec.overlay.addTo(map);
    if (!rec.visible && map.hasLayer(rec.overlay)) map.removeLayer(rec.overlay);
  }

  // ---------------- list in the sidebar ----------------
  function renderList() {
    var ul = $('gr-list'); ul.innerHTML = '';
    maps.forEach(function (rec) {
      var li = document.createElement('li');
      var isRaster = rec.kind === 'raster';
      li.innerHTML = '<div class="li-top"><input type="checkbox" title="Show on map"><span class="name"></span></div>' +
        (isRaster ? '<div class="hint" style="margin:2px 0">Georeferenced automatically' + (rec.crsName ? ' (' + rec.crsName + ')' : '') + (rec.status ? ' &middot; ' + rec.status : '') + '</div>' : '') +
        '<input type="range" min="0" max="1" step="0.05" title="Opacity">' +
        '<div class="li-btns">' + (isRaster ? '' : '<button data-a="edit">Control points (' + rec.gcps.length + ')</button>') + '<button data-a="zoom">Zoom</button>' +
        (isRaster ? '' : '<button data-a="export" title="Save the control points as a small JSON file">Export points</button>') + '<button data-a="del">Delete</button></div>';
      li.querySelector('.name').textContent = rec.name;
      li.title = rec.name;
      var cb = li.querySelector('input[type=checkbox]'), rg = li.querySelector('input[type=range]');
      cb.checked = rec.visible; cb.disabled = isRaster ? !rec.layer : rec.gcps.length < 2;
      rg.value = rec.opacity;
      cb.onchange = function () { rec.visible = cb.checked; updateOverlay(rec); save(rec); };
      rg.oninput = function () {
        rec.opacity = +rg.value;
        if (rec.overlay) rec.overlay.setOpacity(rec.opacity);
        if (rec.layer) rec.layer.setOpacity(rec.opacity);
        if (editing === rec) $('gr-opacity').value = rec.opacity;
      };
      rg.onchange = function () { save(rec); };
      if (!isRaster) li.querySelector('[data-a=edit]').onclick = function () { openEditor(rec); };
      li.querySelector('[data-a=zoom]').onclick = function () {
        if (isRaster) { if (rec.raster) map.fitBounds(L.latLngBounds(rec.raster.cornerLatLngs)); return; }
        if (!rec.fit) { P.toast('Add at least 2 control points first.'); return; }
        map.fitBounds(L.latLngBounds([rec.fit.T(0, 0), rec.fit.T(rec.w, 0), rec.fit.T(0, rec.h), rec.fit.T(rec.w, rec.h)]));
      };
      if (!isRaster) li.querySelector('[data-a=export]').onclick = function () {
        var data = JSON.stringify({ type: 'planner-georef', name: rec.name, width: rec.w, height: rec.h, gcps: rec.gcps }, null, 1);
        var a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
        a.download = rec.name.replace(/\.[^.]+$/, '') + '.georef.json';
        document.body.appendChild(a); a.click(); a.remove();
      };
      li.querySelector('[data-a=del]').onclick = function () {
        if (!confirm('Delete "' + rec.name + '" from this browser?')) return;
        if (editing === rec) closeEditor();
        if (rec.overlay) map.removeLayer(rec.overlay);
        if (rec.layer) map.removeLayer(rec.layer);
        if (rec.url) URL.revokeObjectURL(rec.url);
        maps.splice(maps.indexOf(rec), 1);
        tx('readwrite', function (st) { st.delete(rec.id); });
        renderList();
      };
      ul.appendChild(li);
    });
  }

  function addRecord(rec) {
    maps.push(rec);
    if (rec.kind === 'raster') return openRaster(rec);
    rec.url = URL.createObjectURL(rec.blob);
    updateOverlay(rec);
    return Promise.resolve(rec);
  }
  /** GeoTIFF / world-file maps: open the file and show it as a tiled layer. */
  function openRaster(rec) {
    var file = rec.blob instanceof File ? rec.blob : new File([rec.blob], rec.name, { type: rec.blob.type });
    return Raster.open(file, rec.side || {}).then(function (r) {
      if (!r.georef) throw new Error(r.georefError || 'no georeferencing found');
      rec.raster = r; rec.crsName = r.crsName; rec.w = r.w; rec.h = r.h;
      rec.layer = new Raster.Layer(r, { opacity: rec.opacity });
      updateOverlay(rec); renderList();
      return rec;
    }).catch(function (e) { rec.status = 'could not open: ' + e.message; renderList(); throw e; });
  }
  function prepareLayer(rec) {
    if (rec.prepared) return;
    rec.prepared = true;
    rec.status = 'preparing…'; renderList();
    rec.layer.prepare(function (f) { rec.status = 'preparing ' + Math.round(f * 100) + '%'; renderList(); })
      .then(function () { rec.status = ''; renderList(); });
  }

  // load stored maps
  tx('readonly', function (st) { return st.getAll(); }).then(function (all) {
    (all || []).forEach(function (rec) { addRecord(rec).catch(function () {}); }); renderList();
  }).catch(function () { /* IndexedDB unavailable (private mode) */ });

  function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  var SIDE_EXT = /\.(tfw|tifw|jgw|jpgw|pgw|pngw|wld|gfw|prj|aux\.xml)$/i;
  function baseName(n) { return n.replace(/\.aux\.xml$/i, '').replace(/\.[^.]+$/, '').toLowerCase(); }

  $('gr-add').onchange = function () {
    var files = Array.prototype.slice.call(this.files); this.value = '';
    addMapFiles(files);
  };
  /** Add map images (with any side files); also used when files are dropped on the page. */
  function addMapFiles(files) {
    var images = files.filter(function (f) { return !SIDE_EXT.test(f.name); });
    if (!images.length) { P.toast('Choose the map image itself (.tif, .jpg, .png), together with any side files.', 6000); return; }
    images.forEach(function (f) {
      var sides = files.filter(function (s) { return SIDE_EXT.test(s.name) && baseName(s.name) === baseName(f.name); });
      Promise.all(sides.map(function (s) {
        var ext = /\.aux\.xml$/i.test(s.name) ? 'aux.xml' : s.name.split('.').pop().toLowerCase().replace(/^(tifw)$/, 'tfw').replace(/^(jpgw)$/, 'jgw').replace(/^(pngw)$/, 'pgw');
        return s.text().then(function (t) { return [ext, t]; });
      })).then(function (pairs) {
        var side = {}; pairs.forEach(function (p) { side[p[0]] = p[1]; });
        P.toast('Opening ' + f.name + '…', 3000);
        return Raster.open(f, side).then(function (r) {
          if (r.georef) {
            var rec = { id: newId(), name: f.name, kind: 'raster', blob: f, side: side, opacity: 0.85, visible: true, gcps: [] };
            return addRecord(rec).then(function () {
              save(rec); renderList();
              map.fitBounds(L.latLngBounds(r.cornerLatLngs));
              P.toast(f.name + ' placed automatically (' + r.crsName + ').', 5000);
            });
          }
          // no usable georeferencing: fall back to control points
          if (r.georefError) P.toast(f.name + ': ' + r.georefError + '. You can place it with control points instead.', 8000);
          return toDisplayable(f, r).then(function (blob) {
            var rec = { id: newId(), name: f.name, kind: 'image', blob: blob, w: r.w, h: r.h, gcps: [], opacity: 0.7, visible: true };
            return addRecord(rec).then(function () { save(rec); renderList(); openEditor(rec); });
          });
        });
      }).catch(function (e) { P.toast('Could not open ' + f.name + ': ' + e.message, 8000); });
    });
  }
  P.addMapFiles = addMapFiles;
  /** Browsers cannot show TIFFs directly: render one to a PNG (at most 8000 px across) for the control-point workflow. */
  function toDisplayable(file, r) {
    if (!/\.tiff?$/i.test(file.name)) return Promise.resolve(file);
    var f = Math.max(1, Math.ceil(Math.max(r.w, r.h) / 8000));
    var p = f === 1 ? r.source.window(0, 0, r.w, r.h).then(function (reg) { return reg.canvas; })
                    : r.source.overviews([f]).then(function (o) { return o[0].canvas; });
    return p.then(function (c) {
      r.w = c.width; r.h = c.height;
      return new Promise(function (res) { c.toBlob(res, 'image/png'); });
    });
  }

  $('gr-import').onchange = function () {
    var f = this.files[0]; this.value = '';
    if (!f) return;
    f.text().then(function (t) {
      var j = JSON.parse(t);
      if (!j.gcps) throw new Error('not a control-point file');
      var rec = maps.filter(function (m) { return m.name === j.name; })[0] ||
                maps.filter(function (m) { return m.w === j.width && m.h === j.height; })[0];
      if (!rec) { P.toast('Add the map image "' + j.name + '" first, then import its points.', 6000); return; }
      if (rec.w !== j.width || rec.h !== j.height) {
        if (!confirm('Image size differs (' + rec.w + 'x' + rec.h + ' vs ' + j.width + 'x' + j.height + '). Scale the points to fit?')) return;
        j.gcps.forEach(function (g) { g.u *= rec.w / j.width; g.v *= rec.h / j.height; });
      }
      rec.gcps = j.gcps; rec.visible = true; updateOverlay(rec); save(rec); renderList();
      P.toast('Loaded ' + j.gcps.length + ' control points for ' + rec.name);
    }).catch(function (e) { P.toast('Could not import: ' + e.message, 6000); });
  };

  // ---------------- editor ----------------
  var editing = null, imgMap = null, imgLayer = null, pending = null;
  var imgMarkers = L.layerGroup(), mapMarkers = L.layerGroup();
  function gcpIcon(label, isPending) {
    return L.divIcon({ className: 'gcp' + (isPending ? ' pending' : ''), html: label, iconSize: [18, 18] });
  }
  function uvToLL(u, v) { return L.latLng(-v, u); }

  function openEditor(rec) {
    if (editing && editing !== rec) closeEditor();
    editing = rec; pending = null;
    $('gr-panel').hidden = false; document.body.classList.add('gr-open');
    $('gr-title').textContent = rec.name;
    $('gr-opacity').value = rec.opacity;
    setTimeout(function () { map.invalidateSize(); }, 50);
    if (!imgMap) {
      imgMap = L.map('gr-image', { crs: L.CRS.Simple, minZoom: -8, maxZoom: 5, zoomSnap: 0.25, attributionControl: false });
      imgMarkers.addTo(imgMap);
      imgMap.on('click', function (e) {
        var u = e.latlng.lng, v = -e.latlng.lat;
        if (u < 0 || v < 0 || u > editing.w || v > editing.h) return;
        pending = { u: u, v: v }; renderMarkers();
        step();
      });
    }
    if (imgLayer) imgMap.removeLayer(imgLayer);
    var b = L.latLngBounds(uvToLL(0, rec.h), uvToLL(rec.w, 0));
    imgLayer = L.imageOverlay(rec.url, b).addTo(imgMap);
    setTimeout(function () { imgMap.invalidateSize(); imgMap.fitBounds(b); }, 60);
    mapMarkers.addTo(map);
    P.clickHandler = function (e) {
      if (!pending) { P.toast('First click the point on the scanned map (right-hand panel).'); return; }
      addGcp(e.latlng.lat, e.latlng.lng);
    };
    $('map').classList.add('mode-gcp');
    renderMarkers(); renderTable(); step();
  }
  function closeEditor() {
    if (!editing) return;
    save(editing);
    editing = null; pending = null; P.clickHandler = null;
    $('map').classList.remove('mode-gcp');
    imgMarkers.clearLayers(); mapMarkers.clearLayers(); map.removeLayer(mapMarkers);
    $('gr-panel').hidden = true; document.body.classList.remove('gr-open');
    setTimeout(function () { map.invalidateSize(); }, 50);
    renderList();
  }
  $('gr-close').onclick = closeEditor;
  $('gr-opacity').oninput = function () {
    if (!editing) return;
    editing.opacity = +this.value; if (editing.overlay) editing.overlay.setOpacity(editing.opacity);
  };

  function step() {
    var n = editing.gcps.length, s;
    if (pending) s = 'Point ' + (n + 1) + ': now click the same spot on the main map, or type its coordinates below.';
    else if (n === 0) s = 'Click a recognisable spot on the scan (a grid intersection, trig beacon, peak or road junction). Zoom with the mouse wheel.';
    else if (n === 1) s = 'Add a second point far from the first.';
    else if (n === 2) s = 'Two points give a rough fit (shift, scale, rotation). Add a third or more, spread across the sheet, for a better fit.';
    else s = 'Fitted from ' + n + ' points. Drag any numbered marker (either side) to adjust it. Points with a large error are probably mis-clicked.';
    $('gr-step').textContent = s;
  }
  function addGcp(lat, lng) {
    editing.gcps.push({ u: pending.u, v: pending.v, lat: lat, lng: lng });
    pending = null; editing.visible = true;
    refresh();
  }
  $('gr-coord-go').onclick = function () {
    if (!editing) return;
    if (!pending) { P.toast('First click the point on the scanned map.'); return; }
    var c = P.parseCoord($('gr-coord').value);
    if (!c) { P.toast('Could not read those coordinates. Try "-33.9575, 18.4033" or 33°57\'27"S 18°24\'12"E', 6000); return; }
    $('gr-coord').value = '';
    addGcp(c[0], c[1]);
  };
  $('gr-coord').onkeydown = function (e) { if (e.key === 'Enter') $('gr-coord-go').click(); };

  function refresh() {
    updateOverlay(editing); renderMarkers(); renderTable(); step(); save(editing); renderList();
  }
  function renderMarkers() {
    imgMarkers.clearLayers(); mapMarkers.clearLayers();
    if (!editing) return;
    editing.gcps.forEach(function (g, i) {
      var mi = L.marker(uvToLL(g.u, g.v), { icon: gcpIcon(i + 1), draggable: true }).addTo(imgMarkers);
      mi.on('dragend', function (e) { g.u = e.target.getLatLng().lng; g.v = -e.target.getLatLng().lat; refresh(); });
      var mm = L.marker([g.lat, g.lng], { icon: gcpIcon(i + 1), draggable: true, bubblingMouseEvents: false }).addTo(mapMarkers);
      mm.on('dragend', function (e) { var p = e.target.getLatLng(); g.lat = p.lat; g.lng = p.lng; refresh(); });
      mm.on('click', function (e) { L.DomEvent.stop(e); });
    });
    if (pending) L.marker(uvToLL(pending.u, pending.v), { icon: gcpIcon('?', true), interactive: false }).addTo(imgMarkers);
  }
  function renderTable() {
    var tb = $('gr-table').querySelector('tbody'); tb.innerHTML = '';
    var f = editing.fit, worst = -1;
    if (f && editing.gcps.length > 3) { var mx = 0; f.errs.forEach(function (e, i) { if (e > mx) { mx = e; worst = i; } }); if (mx < 2 * f.rms) worst = -1; }
    editing.gcps.forEach(function (g, i) {
      var tr = document.createElement('tr');
      if (i === worst) tr.className = 'bad';
      tr.innerHTML = '<td>' + (i + 1) + '</td><td>' + g.lat.toFixed(5) + ', ' + g.lng.toFixed(5) + '</td><td>' +
        (f && editing.gcps.length > 2 ? Math.round(f.errs[i]) + ' m' : '&ndash;') + '</td><td><button title="Delete">&#x2715;</button></td>';
      tr.querySelector('button').onclick = function () { editing.gcps.splice(i, 1); refresh(); };
      tr.ondblclick = function () { map.panTo([g.lat, g.lng]); imgMap.panTo(uvToLL(g.u, g.v)); };
      tb.appendChild(tr);
    });
    $('gr-rms').textContent = f ? (f.kind === 'affine' && editing.gcps.length > 3 ? 'RMS error ' + f.rms.toFixed(1) + ' m (' + f.kind + ' fit). ' : f.kind + ' fit. ') + 'Double-click a row to show that point.' : '';
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && editing && pending) { pending = null; renderMarkers(); step(); }
  });
})();
