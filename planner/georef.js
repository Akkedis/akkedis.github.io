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
                  gcps: rec.gcps || [], opacity: rec.opacity, visible: rec.visible, method: rec.method || 'auto', adjust: rec.adjust || null };
    return tx('readwrite', function (st) { st.put(clean); }).catch(function (e) { P.toast('Could not save map: ' + e.message, 6000); });
  }

  var maps = [];   // records + runtime fields (url, overlay)

  // ---------------- transform: see warp.js ----------------
  function applyColours(rec) {
    var lay = rec.kind === 'raster' ? rec.layer : rec.overlay;
    if (lay && map.hasLayer(lay) && P.adjust) P.adjust.apply(lay, rec.adjust, rec.id);
  }
  /** An image or canvas of the whole map, for "Auto white". */
  function colourSource(rec) {
    if (rec.kind === 'raster') { var o = rec.layer && rec.layer._ovs; return o && o.length ? o[o.length - 1].canvas : null; }
    return rec.bmp || null;
  }
  function updateOverlay(rec) {
    if (rec.kind === 'raster') {
      if (!rec.layer) return;
      rec.layer.setOpacity(rec.opacity);
      if (rec.visible && !map.hasLayer(rec.layer)) { rec.layer.addTo(map); prepareLayer(rec); }
      applyColours(rec);
      if (!rec.visible && map.hasLayer(rec.layer)) map.removeLayer(rec.layer);
      return;
    }
    var f = Warp.fit(rec.gcps, rec.method || 'auto', rec.w, rec.h);
    rec.fit = f;
    if (!f) { if (rec.overlay) { map.removeLayer(rec.overlay); rec.overlay = null; } return; }
    if (!rec.bmp) rec.bmp = createImageBitmap(rec.blob).catch(function () { P.toast('This image is too large for the browser to warp.', 6000); return null; });
    if (!rec.overlay) rec.overlay = new Warp.MeshLayer(rec.bmp, rec.w, rec.h, { opacity: rec.opacity });
    rec.overlay.setFit(f);
    if (rec.visible && !map.hasLayer(rec.overlay)) rec.overlay.addTo(map);
    applyColours(rec);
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
        '<div class="li-btns">' + (isRaster ? '' : '<button data-a="edit">Control points (' + rec.gcps.length + ')</button>') + '<button data-a="zoom">Zoom</button><button data-a="col" title="Brightness, contrast, saturation and colour balance">Colours</button>' +
        (isRaster ? '' : '<button data-a="tif" title="Save the corrected map as a GeoTIFF: opens in this planner on any device, and in QGIS, Avenza and other map apps">Download GeoTIFF</button>' +
                         '<button data-a="jpg" title="A normal JPEG of the corrected map (opens in any photo viewer) plus a world file and projection file in a ZIP, so map apps can place it">Download JPEG + world file</button>' +
                         '<button data-a="export" title="Save just the control points as a small file (you also need the original image to use them)">Export points</button>') + '<button data-a="del">Delete</button></div>';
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
      var colBtn = li.querySelector('[data-a=col]');
      colBtn.onclick = function () {
        var open = li.querySelector('.adj');
        if (open) { open.remove(); rec.adjOpen = false; return; }
        rec.adjust = P.adjust.make(rec.adjust); rec.adjOpen = true;
        li.appendChild(P.adjust.ui(rec.adjust, function () { applyColours(rec); clearTimeout(rec.adjSave); rec.adjSave = setTimeout(function () { save(rec); }, 400); },
                                   function () { return colourSource(rec); }));
      };
      if (rec.adjOpen) setTimeout(function () { colBtn.onclick(); }, 0);
      li.querySelector('[data-a=zoom]').onclick = function () {
        if (isRaster) { if (rec.raster) map.fitBounds(L.latLngBounds(rec.raster.cornerLatLngs)); return; }
        if (!rec.fit) { P.toast('Add at least 2 control points first.'); return; }
        map.fitBounds(L.latLngBounds([rec.fit.T(0, 0), rec.fit.T(rec.w, 0), rec.fit.T(0, rec.h), rec.fit.T(rec.w, rec.h)]));
      };
      if (!isRaster) li.querySelector('[data-a=jpg]').onclick = function () {
        var btn = this;
        if (!rec.fit) { P.toast('Add at least 2 control points first.'); return; }
        if (btn.disabled) return;
        btn.disabled = true; btn.textContent = 'Saving\u2026';
        var base = rec.name.replace(/\.[^.]+$/, '') + '_georef';
        Promise.resolve(rec.bmp || createImageBitmap(rec.blob)).then(function (img) {
          if (!img) throw new Error('the image could not be opened');
          return Warp.exportJpegWorld(img, rec.w, rec.h, rec.fit, { name: base });
        }).then(function (blob) {
          var a = document.createElement('a');
          a.href = URL.createObjectURL(blob); a.download = base + '.zip';
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
          P.toast('Saved ' + a.download + ' (' + (blob.size / 1048576).toFixed(1) + ' MB): unzip it, the JPEG opens anywhere; keep the .jgw and .prj next to it for map apps.', 8000);
        }).catch(function (e) { P.toast('Could not save: ' + e.message, 6000); })
          .then(function () { btn.disabled = false; btn.textContent = 'Download JPEG + world file'; });
      };
      if (!isRaster) li.querySelector('[data-a=tif]').onclick = function () {
        var btn = this;
        if (!rec.fit) { P.toast('Add at least 2 control points first.'); return; }
        if (btn.disabled) return;
        btn.disabled = true;
        Promise.resolve(rec.bmp || createImageBitmap(rec.blob)).then(function (img) {
          if (!img) throw new Error('the image could not be opened');
          return Warp.exportGeoTiff(img, rec.w, rec.h, rec.fit, { progress: function (f) { btn.textContent = 'Saving ' + Math.round(f * 100) + '%'; } });
        }).then(function (blob) {
          var a = document.createElement('a');
          a.href = URL.createObjectURL(blob); a.download = rec.name.replace(/\.[^.]+$/, '') + '_georef.tif';
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
          P.toast('Saved ' + a.download + ' (' + (blob.size / 1048576).toFixed(1) + ' MB).', 5000);
        }).catch(function (e) { P.toast('Could not save: ' + e.message, 6000); })
          .then(function () { btn.disabled = false; btn.textContent = 'Download GeoTIFF'; });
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
      imgMap = L.map('gr-image', { crs: L.CRS.Simple, minZoom: -8, maxZoom: 3, zoomSnap: 0, zoomDelta: 0.5, wheelPxPerZoomLevel: 120, attributionControl: false });
      imgMarkers.addTo(imgMap);
      imgMap.on('move zoomend', syncMapToImage);
      P.imgMap = imgMap;
      imgMap.on('click', function (e) {
        var u = e.latlng.lng, v = -e.latlng.lat;
        if (u < 0 || v < 0 || u > editing.w || v > editing.h) return;
        if (grMode) { gridPick(u, v); return; }
        pending = { u: u, v: v }; renderMarkers();
        step();
      });
    }
    if (imgLayer) imgMap.removeLayer(imgLayer);
    var b = L.latLngBounds(uvToLL(0, rec.h), uvToLL(rec.w, 0));
    // tiles from a pyramid of smaller copies: smooth zooming even for very large scans
    if (!rec.bmp) rec.bmp = createImageBitmap(rec.blob).catch(function () { P.toast('This image is too large for the browser.', 6000); return null; });
    imgLayer = new Warp.ImageLayer(rec.bmp, rec.w, rec.h).addTo(imgMap);
    setTimeout(function () { imgMap.invalidateSize(); if (followOn()) startFollow(); else imgMap.fitBounds(b); }, 60);
    mapMarkers.addTo(map);
    P.clickHandler = function (e) {
      if (!pending) { P.toast('First click the point on the scanned map (right-hand panel).'); return; }
      addGcp(e.latlng.lat, e.latlng.lng);
    };
    $('map').classList.add('mode-gcp');
    lastUV = null; $('gr-follow').checked = false;
    renderMarkers(); renderTable(); step(); updateFollowBox();
  }
  function closeEditor() {
    if (!editing) return;
    save(editing);
    editing = null; pending = null; P.clickHandler = null; grMode = null; gridCross = null;
    $('map').classList.remove('mode-gcp');
    imgMarkers.clearLayers(); mapMarkers.clearLayers(); map.removeLayer(mapMarkers);
    $('gr-panel').hidden = true; document.body.classList.remove('gr-open');
    setTimeout(function () { map.invalidateSize(); }, 50);
    renderList();
  }
  $('gr-close').onclick = closeEditor;

  // ---------------- auto-georeference from a printed grid ----------------
  var grMode = null, gridColor = null, gridCross = null;
  var dotRendererImg = L.canvas({ padding: 0.2 }), dotRendererMap = L.canvas({ padding: 0.2 });
  var GRID_CRS = [['utm34', 'UTM zone 34 South (WGS84)'], ['utm33', 'UTM zone 33 South (WGS84)'], ['utm35', 'UTM zone 35 South (WGS84)'],
                  ['utm36', 'UTM zone 36 South (WGS84)']];
  [15, 17, 19, 21, 23, 25, 27, 29, 31, 33].forEach(function (z) { GRID_CRS.push(['lo' + z, 'Lo' + z + ' (Hartebeesthoek94), Y and X']); });
  GRID_CRS.push(['ll', 'Latitude / longitude (spacing in minutes)']);
  GRID_CRS.forEach(function (c) { var o = document.createElement('option'); o.value = c[0]; o.textContent = c[1]; $('gg-crs').appendChild(o); });
  $('gg-crs').onchange = function () {
    var ll = this.value === 'll';
    $('gg-unit').textContent = ll ? 'minutes' : 'm';
    $('gg-coords').placeholder = ll ? "its coordinates, e.g. 33°58'S 18°22'E" : /^lo/.test(this.value) ? 'its coordinates (Y X), e.g. -55000 3760000' : 'its coordinates (E N), e.g. 257000 6239000';
    if (ll && +$('gg-spacing').value > 10) $('gg-spacing').value = 1;
    if (!ll && +$('gg-spacing').value < 10) $('gg-spacing').value = 1000;
  };
  function gridProj(key) {
    if (key === 'll') return Promise.resolve({ fwd: function (ll) { return [ll.lng, ll.lat]; }, inv: function (x, y) { return L.latLng(y, x); }, wsu: false });
    var def = /^utm/.test(key) ? '+proj=utm +zone=' + key.slice(3) + ' +south +datum=WGS84 +units=m +no_defs' : Raster.crsDef(2046 + (+key.slice(2) - 15) / 2);
    return Raster.loadProj4().then(function () {
      var tr = proj4('EPSG:4326', def);
      return { fwd: function (ll) { return tr.forward([ll.lng, ll.lat]); }, inv: function (x, y) { var r = tr.inverse([x, y]); return L.latLng(r[1], r[0]); }, wsu: /^lo/.test(key) };
    });
  }
  function ggStatus(t) { $('gg-status').textContent = t; }
  $('gr-grid-open').onclick = function () { $('gr-grid').hidden = !$('gr-grid').hidden; };
  $('gg-close').onclick = function () { $('gr-grid').hidden = true; grMode = null; };
  $('gg-pick').onclick = function () { grMode = 'color'; ggStatus('Click on a grid line in the scan (zoom in so the line is a few pixels wide).'); };
  $('gg-cross').onclick = function () {
    grMode = 'cross'; document.querySelector('input[name=gg-anchor][value=pt]').checked = true;
    ggStatus('Click exactly on a grid crossing in the scan, then type its coordinates below.');
  };
  function gridPick(u, v) {
    var mode = grMode; grMode = null;
    if (mode === 'cross') { gridCross = { u: u, v: v }; renderMarkers(); ggStatus('Crossing marked. Type its coordinates, then Find grid.'); $('gg-coords').focus(); return; }
    // the line colour: within a few pixels, the pixel least like the surrounding paper
    Promise.resolve(editing.bmp).then(function (img) {
      if (!img) return;
      var R = 5, c = document.createElement('canvas'); c.width = c.height = 2 * R + 1;
      var g = c.getContext('2d'); g.drawImage(img, u - R, v - R, 2 * R + 1, 2 * R + 1, 0, 0, 2 * R + 1, 2 * R + 1);
      var d = g.getImageData(0, 0, 2 * R + 1, 2 * R + 1).data, px = [];
      for (var i = 0; i < d.length; i += 4) px.push([d[i], d[i + 1], d[i + 2]]);
      var med = [0, 1, 2].map(function (k) { var a = px.map(function (p) { return p[k]; }).sort(function (x, y) { return x - y; }); return a[a.length >> 1]; });
      // favour pixels right under the click (within 2 px), so a nearby contour or label does not win
      var best = px[0], bd = -1, side = 2 * R + 1;
      px.forEach(function (p, i) {
        var dx = (i % side) - R, dy = Math.floor(i / side) - R, near = Math.max(Math.abs(dx), Math.abs(dy)) <= 2 ? 1 : 0.55;
        var dd = Math.hypot(p[0] - med[0], p[1] - med[1], p[2] - med[2]) * near;
        if (dd > bd) { bd = dd; best = p; }
      });
      gridColor = best;
      $('gg-swatch').style.background = 'rgb(' + best.join(',') + ')'; $('gg-swatch').title = 'rgb(' + best.join(', ') + ')';
      ggStatus(bd < 25 ? 'That spot looks almost like the paper; zoom in and click right on a grid line.' : 'Grid colour picked.');
    });
  }
  function median(a) { var b = a.slice().sort(function (x, y) { return x - y; }); return b[b.length >> 1]; }
  /** Values of a family's lines from rough positions: value(k) = c0 + s*k, with s = +-spacing and c0 a whole multiple of the spacing. */
  function lineValues(byLine, sp) {
    var ks = Object.keys(byLine).map(Number), meds = ks.map(function (k) { return median(byLine[k]); });
    var mk = ks.reduce(function (a, b) { return a + b; }, 0) / ks.length, mm = meds.reduce(function (a, b) { return a + b; }, 0) / meds.length, cov = 0;
    ks.forEach(function (k, i) { cov += (k - mk) * (meds[i] - mm); });
    var s = cov >= 0 ? sp : -sp, votes = {};
    ks.forEach(function (k, i) { var c0 = Math.round((meds[i] - s * k) / sp); votes[c0] = (votes[c0] || 0) + 1; });
    var best = null; Object.keys(votes).forEach(function (c) { if (best === null || votes[c] > votes[best]) best = c; });
    return { c0: +best * sp, s: s, agree: votes[best] / ks.length };
  }
  $('gg-run').onclick = function () {
    var rec = editing; if (!rec) return;
    var crs = $('gg-crs').value, sp = +$('gg-spacing').value, mode = document.querySelector('input[name=gg-anchor]:checked').value;
    if (!gridColor) { ggStatus('First pick the grid colour on the scan.'); return; }
    if (!(sp > 0)) { ggStatus('Enter the grid line spacing.'); return; }
    var spU = crs === 'll' ? sp / 60 : sp;      // grid units: metres, or degrees for latitude/longitude
    var manual = rec.gcps.filter(function (g) { return !g.grid; });
    if (mode === 'fit' && manual.length < 2) { ggStatus('Add at least 2 control points first (rough is fine), or use "one crossing".'); return; }
    var anchorXY = null;
    if (mode === 'pt') {
      if (!gridCross) { ggStatus('Click a grid crossing on the scan first.'); return; }
      var txt = $('gg-coords').value.trim();
      if (crs === 'll') { var c = P.parseCoord(txt); if (c) anchorXY = [c[1], c[0]]; }
      else { var nums = txt.replace(/,/g, ' ').split(/\s+/).map(Number).filter(function (x) { return !isNaN(x); }); if (nums.length === 2) anchorXY = nums; }
      if (!anchorXY) { ggStatus('Type the crossing\'s coordinates, e.g. ' + $('gg-coords').placeholder.replace(/^.*e\.g\. /, '')); return; }
    }
    var btn = $('gg-run'); btn.disabled = true;
    var fitBefore = mode === 'fit' ? Warp.fit(manual, 'auto', rec.w, rec.h) : null;
    Promise.all([Promise.resolve(rec.bmp), gridProj(crs)]).then(function (r) {
      var img = r[0], proj = r[1];
      if (!img) throw new Error('the image could not be opened');
      return Grid.detect(img, { color: gridColor, progress: function (f, t) { ggStatus(t + '… ' + Math.round(f * 100) + '%'); } }).then(function (res) {
        var C = res.crossings, F = res.families, spPx = (F[0].spacing + F[1].spacing) / 2;
        if (C.length < 6) throw new Error('only ' + C.length + ' grid crossings found');
        var valX, valY, xFam;   // which family carries the X (easting / Y-Lo / longitude) values
        if (mode === 'fit') {
          var G = C.map(function (c) { return proj.fwd(fitBefore.T(c.u, c.v)); });
          // the family along whose lines X stays constant carries the X values
          var spread = [0, 1].map(function (fam) {
            var by = {}; C.forEach(function (c, i) { var k = fam ? c.b : c.a; (by[k] = by[k] || []).push(G[i][0]); });
            var sds = Object.keys(by).filter(function (k) { return by[k].length > 2; }).map(function (k) { var a = by[k], m = a.reduce(function (x, y) { return x + y; }, 0) / a.length; return Math.sqrt(a.reduce(function (s, x) { return s + (x - m) * (x - m); }, 0) / a.length); });
            return median(sds.length ? sds : [Infinity]);
          });
          xFam = spread[0] <= spread[1] ? 0 : 1;
          var byX = {}, byY = {};
          C.forEach(function (c, i) { var kx = xFam ? c.b : c.a, ky = xFam ? c.a : c.b; (byX[kx] = byX[kx] || []).push(G[i][0]); (byY[ky] = byY[ky] || []).push(G[i][1]); });
          valX = lineValues(byX, spU); valY = lineValues(byY, spU);
          if (valX.agree < 0.6 || valY.agree < 0.6)
            throw new Error('your control points are too rough to tell the grid lines apart (they need to be within about half a grid square); add or correct points, or use "one crossing"');
        } else {
          // one crossing: lines nearer horizontal carry northing; values grow upwards and to the right (Lo: downwards and to the left)
          var near = null;
          C.forEach(function (c) { var d = Math.hypot(c.u - gridCross.u, c.v - gridCross.v); if (!near || d < near.d) near = { d: d, c: c }; });
          if (!near || near.d > spPx * 0.4) throw new Error('no grid crossing was found where you clicked; click exactly on a crossing');
          xFam = Math.abs(F[0].d[0]) > Math.abs(F[0].d[1]) ? 1 : 0;       // family 0 horizontal-ish -> it is the northing family
          var nX = F[xFam].n, nY = F[1 - xFam].n, flip = proj.wsu ? -1 : 1;
          var sX = (nX[0] > 0 ? 1 : -1) * flip * spU, sY = (nY[1] < 0 ? 1 : -1) * flip * spU;
          var kx0 = xFam ? near.c.b : near.c.a, ky0 = xFam ? near.c.a : near.c.b;
          valX = { c0: anchorXY[0] - sX * kx0, s: sX }; valY = { c0: anchorXY[1] - sY * ky0, s: sY };
        }
        // scale check: how many metres one scan pixel covers must be plausible, and must agree with the
        // control points if there are any (guards against counting only every 5th, thicker line)
        var probe = C[0], kx1 = xFam ? probe.b : probe.a, ky1 = xFam ? probe.a : probe.b;
        var p0 = proj.inv(valX.c0 + valX.s * kx1, valY.c0 + valY.s * ky1), p1 = proj.inv(valX.c0 + valX.s * (kx1 + 1), valY.c0 + valY.s * ky1);
        var mPerPx = p0.distanceTo(p1) / spPx;
        if (manual.length >= 2) {
          var fm = fitBefore || Warp.fit(manual, 'auto', rec.w, rec.h);
          if (fm) {
            var mFit = fm.T(rec.w / 2, rec.h / 2).distanceTo(fm.T(rec.w / 2 + 100, rec.h / 2)) / 100;
            if (mPerPx / mFit > 1.6 || mFit / mPerPx > 1.6)
              throw new Error('the grid found (' + spPx.toFixed(0) + ' px between lines) does not match the scale of your control points; check the line spacing you typed (about ' +
                (crs === 'll' ? (mFit * spPx / 1852).toFixed(2) + ' minutes' : Math.round(mFit * spPx) + ' m') + ' would fit) or the colour');
          }
        }
        if (mPerPx < 0.05 || mPerPx > 200) throw new Error('the scale this gives (' + mPerPx.toFixed(2) + ' m per pixel) is not plausible; check the line spacing');
        var pts = C.map(function (c) {
          var kx = xFam ? c.b : c.a, ky = xFam ? c.a : c.b, ll = proj.inv(valX.c0 + valX.s * kx, valY.c0 + valY.s * ky);
          return { u: c.u, v: c.v, lat: ll.lat, lng: ll.lng, grid: true };
        });
        rec.gcps = rec.gcps.filter(function (g) { return !g.grid; }).concat(pts);
        rec.visible = true; gridCross = null;
        refresh();
        var f = rec.fit;
        ggStatus('Found ' + pts.length + ' grid crossings (lines ' + spPx.toFixed(0) + ' px apart = ' + sp + (crs === 'll' ? '\u2032' : ' m') + ', so ' + mPerPx.toFixed(2) + ' m per scan pixel). ' +
          (manual.length ? 'Your ' + manual.length + ' own point(s) are now only used as checks; delete any with a large error. ' : '') +
          (f && f.rms !== null && isFinite(f.rms) ? f.label + ', check error ' + f.rms.toFixed(1) + ' m.' : ''));
      });
    }).catch(function (e) { ggStatus('Could not finish: ' + e.message); })
      .then(function () { btn.disabled = false; });
  };

  // ---------------- keep the scan and the main map on the same spot and scale ----------------
  var syncing = false, lastUV = null, MERC = L.CRS.EPSG3857;
  function followOn() { return !!(editing && editing.fit && imgMap && $('gr-follow').checked); }
  function metresPerScreenPx(lat, z) { return 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, z); }
  function metresPerImgPx(u, v) {
    var T = editing.fit.T, a = T(u, v);
    return (a.distanceTo(T(u + 20, v)) + a.distanceTo(T(u, v + 20))) / 40;
  }
  /** Image pixel at a map position: Newton's method on the fitted transform (works for every correction type). */
  function llToImg(ll) {
    var T = editing.fit.T, target = MERC.project(ll), uv = lastUV ? lastUV.slice() : [editing.w / 2, editing.h / 2];
    for (var it = 0; it < 25; it++) {
      var p = MERC.project(T(uv[0], uv[1])), pu = MERC.project(T(uv[0] + 1, uv[1])), pv = MERC.project(T(uv[0], uv[1] + 1));
      var a = pu.x - p.x, b = pv.x - p.x, c = pu.y - p.y, d = pv.y - p.y, det = a * d - b * c;
      if (!det) break;
      var ex = target.x - p.x, ey = target.y - p.y, du = (d * ex - b * ey) / det, dv = (-c * ex + a * ey) / det;
      uv[0] += du; uv[1] += dv;
      if (Math.abs(du) + Math.abs(dv) < 0.05) break;
    }
    return isFinite(uv[0]) && isFinite(uv[1]) ? uv : null;
  }
  /** Start following: if the main map is not over the scanned map, go there first. */
  function startFollow() {
    if (!followOn()) return;
    var T = editing.fit.T, w = editing.w, h = editing.h;
    var bounds = L.latLngBounds([T(0, 0), T(w, 0), T(w, h), T(0, h), T(w / 2, h / 2)]);
    if (!bounds.contains(map.getCenter())) { lastUV = null; map.fitBounds(bounds, { animate: false }); }
    syncImageToMap();
  }
  function clampZ(m, z) { return Math.max(m.getMinZoom(), Math.min(m.getMaxZoom(), z)); }
  function syncImageToMap() {
    if (!followOn() || syncing) return;
    var c = map.getCenter(), uv = llToImg(c);
    if (!uv) return;
    lastUV = uv;
    var z = Math.log2(metresPerImgPx(uv[0], uv[1]) / metresPerScreenPx(c.lat, map.getZoom()));
    syncing = true;
    try { imgMap.setView(uvToLL(uv[0], uv[1]), clampZ(imgMap, z), { animate: false }); } finally { syncing = false; }
  }
  function syncMapToImage() {
    if (!followOn() || syncing) return;
    var c = imgMap.getCenter(), u = c.lng, v = -c.lat, ll = editing.fit.T(u, v);
    lastUV = [u, v];
    var mScreen = metresPerImgPx(u, v) / Math.pow(2, imgMap.getZoom());
    var z = Math.log2(156543.03392 * Math.cos(ll.lat * Math.PI / 180) / mScreen);
    syncing = true;
    try { map.setView(ll, clampZ(map, z), { animate: false }); } finally { syncing = false; }
  }
  map.on('move zoomend', syncImageToMap);
  $('gr-follow').onchange = function () {
    if (editing) editing.followTouched = true;
    if (this.checked) startFollow();
  };
  function updateFollowBox() {
    var box = $('gr-follow'), ok = !!(editing && editing.fit);
    box.disabled = !ok;
    box.parentElement.title = ok ? 'Pan or zoom either view and the other follows to the same spot and scale' : 'Add at least 2 control points first';
    // switch on by itself once the fit is reliable (3 points), unless you have turned it off
    if (ok && !editing.followTouched && editing.gcps.length >= 3 && !box.checked) { box.checked = true; startFollow(); }
    if (!ok) box.checked = false;
  }
  $('gr-method').onchange = function () { if (!editing) return; editing.method = this.value; refresh(); };
  $('gr-opacity').oninput = function () {
    if (!editing) return;
    editing.opacity = +this.value; if (editing.overlay) editing.overlay.setOpacity(editing.opacity);
  };

  function step() {
    var n = editing.gcps.length, s;
    if (pending) s = 'Point ' + (n + 1) + ': now click the same spot on the main map, or type its coordinates below.';
    else if (n === 0) s = 'Click a recognisable spot on the scan (a grid intersection, trig beacon, peak or road junction). Zoom with the mouse wheel.';
    else if (n === 1) s = 'Add a second point far from the first.';
    else if (n === 2) s = 'Two points give a rough fit (shift, scale, rotation). Add more, spread across the whole sheet (corners and middle).';
    else if (n < 6) s = 'Fitted from ' + n + ' points. Add points near all four corners and the middle; 6 or more allow perspective and warped-paper corrections.';
    else s = 'Fitted from ' + n + ' points. Drag any numbered marker (either side) to adjust it. A point marked red is probably mis-clicked. For warped paper, add points wherever the map still looks off.';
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
    updateOverlay(editing); renderMarkers(); renderTable(); step(); save(editing); renderList(); updateFollowBox();
  }
  function renderMarkers() {
    imgMarkers.clearLayers(); mapMarkers.clearLayers();
    if (!editing) return;
    var num = 0;
    editing.gcps.forEach(function (g, i) {
      if (g.grid) {
        L.circleMarker(uvToLL(g.u, g.v), { radius: 2.5, color: '#c2185b', weight: 1, fillOpacity: 0.8, interactive: false, renderer: dotRendererImg }).addTo(imgMarkers);
        L.circleMarker([g.lat, g.lng], { radius: 2.5, color: '#c2185b', weight: 1, fillOpacity: 0.8, interactive: false, renderer: dotRendererMap }).addTo(mapMarkers);
        return;
      }
      num++;
      var mi = L.marker(uvToLL(g.u, g.v), { icon: gcpIcon(num), draggable: true }).addTo(imgMarkers);
      mi.on('dragend', function (e) { g.u = e.target.getLatLng().lng; g.v = -e.target.getLatLng().lat; refresh(); });
      var mm = L.marker([g.lat, g.lng], { icon: gcpIcon(num), draggable: true, bubblingMouseEvents: false }).addTo(mapMarkers);
      mm.on('dragend', function (e) { var p = e.target.getLatLng(); g.lat = p.lat; g.lng = p.lng; refresh(); });
      mm.on('click', function (e) { L.DomEvent.stop(e); });
    });
    if (pending) L.marker(uvToLL(pending.u, pending.v), { icon: gcpIcon('?', true), interactive: false }).addTo(imgMarkers);
    if (gridCross) L.marker(uvToLL(gridCross.u, gridCross.v), { icon: gcpIcon('+', true), interactive: false }).addTo(imgMarkers);
  }
  function renderTable() {
    var tb = $('gr-table').querySelector('tbody'); tb.innerHTML = '';
    var f = editing.fit, errs = f && f.errs, worst = -1;
    if (errs && editing.gcps.length > 4) {
      var mx = 0, med = errs.slice().sort(function (a, b) { return a - b; })[Math.floor(errs.length / 2)];
      errs.forEach(function (e, i) { if (e > mx) { mx = e; worst = i; } });
      if (mx < Math.max(3 * med, 10)) worst = -1;      // only flag a point that is clearly off compared with the rest
    }
    var num = 0, gridErrs = [], gridN = 0;
    editing.gcps.forEach(function (g, i) {
      if (g.grid) { gridN++; if (errs && isFinite(errs[i])) gridErrs.push(errs[i]); return; }
      num++;
      var tr = document.createElement('tr');
      if (i === worst) { tr.className = 'bad'; tr.title = 'Much larger than the others: probably mis-clicked'; }
      var e = errs ? errs[i] : null;
      tr.innerHTML = '<td>' + num + '</td><td>' + g.lat.toFixed(5) + ', ' + g.lng.toFixed(5) + '</td><td>' +
        (e === null ? '&ndash;' : isFinite(e) ? Math.round(e) + ' m' : '?') + '</td><td><button title="Delete">&#x2715;</button></td>';
      tr.querySelector('button').onclick = function () { editing.gcps.splice(i, 1); refresh(); };
      tr.ondblclick = function () { map.panTo([g.lat, g.lng]); imgMap.panTo(uvToLL(g.u, g.v)); };
      tb.appendChild(tr);
    });
    if (gridN) {
      gridErrs.sort(function (a, b) { return a - b; });
      var trg = document.createElement('tr'); trg.className = 'grid-row';
      trg.innerHTML = '<td>&#x25A6;</td><td>' + gridN + ' grid crossings</td><td>' + (gridErrs.length ? gridErrs[Math.floor(gridErrs.length / 2)].toFixed(1) + ' m' : '&ndash;') +
        '</td><td><button title="Remove the grid points">&#x2715;</button></td>';
      trg.title = 'Median check error of the grid crossings';
      trg.querySelector('button').onclick = function () { editing.gcps = editing.gcps.filter(function (g) { return !g.grid; }); refresh(); };
      tb.insertBefore(trg, tb.firstChild);
    }
    var txt = '';
    if (f) {
      txt = (f.auto ? 'Auto: ' : '') + f.label + '. ';
      if (f.rms !== null && isFinite(f.rms)) txt += 'Check error ' + f.rms.toFixed(1) + ' m (how far each point would be off if you had not clicked it). ';
      else txt += 'Add more points to get a check error. ';
      var others = f.options.filter(function (o) { return o.kind !== f.kind && o.rms !== null && isFinite(o.rms); })
        .map(function (o) { return o.label.replace(/ \(.*\)/, '') + ' ' + o.rms.toFixed(1) + ' m'; });
      if (others.length) txt += 'Others: ' + others.join(', ') + '. ';
      txt += 'Double-click a row to show that point.';
    }
    $('gr-rms').textContent = txt;
    // method picker shows what each method needs
    var sel = $('gr-method');
    if (sel) {
      sel.value = editing.method || 'auto';
      Array.prototype.forEach.call(sel.options, function (o) {
        var m = Warp.METHODS[o.value];
        o.disabled = !!(m && editing.gcps.length < m.min);
      });
    }
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && editing && pending) { pending = null; renderMarkers(); step(); }
  });
})();
