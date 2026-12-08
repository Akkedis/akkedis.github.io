/* Route planner: drawing, OSM routing (BRouter), elevation profile and stats.
   Plain browser JS, no build step. Exposes window.Planner for georef.js. */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var Planner_foldedAtStart = [], Planner_openState = {};
  var STORE = 'planner.v1';
  var saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { saved = {}; }
  var ready = false;
  function persist() {
    if (!ready) return;
    saved.pts = pts;
    saved.name = $('plan-name').value;
    saved.profile = $('profile').value;
    saved.view = { c: map.getCenter(), z: map.getZoom() };
    saved.activeId = activeId;
    delete saved.refs;   // moved to the Lines store
    var al = activeLine();
    if (al) { al.pts = pts; al.name = $('plan-name').value || al.name; scheduleLinesSave(); }
    try { localStorage.setItem(STORE, JSON.stringify(saved)); } catch (e) { /* storage full */ }
  }

  // ======================================================================
  //  Map and layers
  // ======================================================================
  // Shift+drag = Leaflet's box zoom; Ctrl+drag selects points (see boxSelect)
  var map = L.map('map', { zoomControl: true, maxZoom: 22 });
  if (saved.view) map.setView(saved.view.c, saved.view.z);
  else map.setView([-33.8596, 19.1826], 12);

  map.createPane('georefPane').style.zIndex = 350;   // scanned maps: above base tiles, below lines

  var NGI_ATTR = 'State Copyright &copy; <a href="http://www.ngi.gov.za/">CD:NGI</a>';
  var OSM_ATTR = '&copy; <a href="https://openstreetmap.org/copyright">OpenStreetMap</a> contributors';
  var ESRI_ATTR = 'Imagery &copy; Esri, Maxar, Earthstar Geographics and the GIS user community';
  var COCT_URL = 'https://cityimg.capetown.gov.za/erdas-iws/ogc/wms/GeoSpatial%20Datasets';
  var COCT_BOUNDS = L.latLngBounds([-34.37, 18.29], [-33.46, 19.09]);

  // ---- tile layers that keep zooming into the last real imagery when a provider runs out of detail ----
  // When a tile is missing (404) or is a provider's "no imagery" placeholder, the tile at the next lower zoom is
  // fetched and enlarged instead, up to maxFallback levels.
  function tileUrl(layer, c) {
    if (layer.getTileUrl !== L.TileLayer.prototype.getTileUrl) return layer.getTileUrl(c);   // e.g. Bing quadkeys
    return L.Util.template(layer._url, L.extend({ s: layer._getSubdomain(c), x: c.x, y: c.y, z: c.z, r: '' }, layer.options));
  }
  /** Fill `tile` (a div) with the image for coords, falling back to lower zooms. urlAt(c) may return null to skip a level. */
  function fallbackTile(layer, coords, done, opts) {
    var tile = document.createElement('div'), img = document.createElement('img');
    var ts = layer.getTileSize(), d = Math.max(0, coords.z - (opts.maxNative || coords.z)), tries = 0;
    tile.style.overflow = 'hidden';
    img.alt = ''; img.setAttribute('role', 'presentation'); img.style.position = 'absolute';
    img.style.maxWidth = 'none';
    tile.appendChild(img);
    var objectUrl = null;
    function place() {
      var f = 1 << d, cx = coords.x >> d, cy = coords.y >> d;
      img.style.width = ts.x * f + 'px'; img.style.height = ts.y * f + 'px';
      img.style.left = -(coords.x - (cx << d)) * ts.x + 'px'; img.style.top = -(coords.y - (cy << d)) * ts.y + 'px';
      return { x: cx, y: cy, z: coords.z - d };
    }
    function load() {
      var c = place(), url = opts.urlAt(c, d);
      if (!url) { fail(); return; }
      if (opts.isBlank) {
        // providers that answer "no imagery" with a placeholder picture: inspect the response first
        fetch(url).then(function (r) { if (!r.ok) throw new Error(r.status); return r.blob(); }).then(function (b) {
          if (opts.isBlank(b)) throw new Error('placeholder');
          if (objectUrl) URL.revokeObjectURL(objectUrl);
          img.src = objectUrl = URL.createObjectURL(b);
        }).catch(fail);
      } else img.src = url;
    }
    function fail() {
      tries++;
      if (tries <= (opts.maxFallback || 5) && coords.z - d > (opts.minZoom || 1)) { d++; load(); }
      else done(new Error('no imagery'), tile);
    }
    img.onload = function () { done(null, tile); };
    img.onerror = fail;
    load();
    return tile;
  }
  var FallbackTileLayer = L.TileLayer.extend({
    options: { maxFallback: 5, isBlank: null },
    createTile: function (coords, done) {
      var self = this;
      return fallbackTile(this, coords, done, {
        maxFallback: this.options.maxFallback, isBlank: this.options.isBlank,
        urlAt: function (c) { return tileUrl(self, c); }
      });
    }
  });

  var esriImagery = new FallbackTileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?blankTile=false', {
    attribution: ESRI_ATTR, maxZoom: 22, maxNativeZoom: 21 });
  var wayback = new FallbackTileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?blankTile=false', {
    attribution: ESRI_ATTR + ' (Wayback archive)', maxZoom: 22, maxNativeZoom: 21 });

  // ---- CD:NGI aerial mosaics (WMS), with a picker ----
  var NGI_WMS = 'https://bp-cdngiapollo.dlrrd.gov.za/erdas-iws/ogc/wms/CDNGI_IMAGERY_MOSAICS';
  var NGI_MOSAICS = [
    ['CDNGI_Imagery_25cm_MOSAIC_Western_Cape_2021', 'Western Cape 2021 (25 cm)', [[-34.86, 17.14], [-29.99, 24.51]]],
    ['CDNGI_Imagery_25cm_MOSAIC_KZN_2023', 'KwaZulu-Natal 2023 (25 cm)', [[-31.11, 28.84], [-26.79, 32.91]]],
    ['CDNGI_Imagery_25cm_MOSAIC_Free_State_2023', 'Free State 2023 (25 cm)', [[-30.71, 24.29], [-26.64, 29.81]]],
    ['CDNGI_Imagery_25cm_MOSAIC_Mpumalanga_2024', 'Mpumalanga 2024 (25 cm)', [[-27.56, 28.19], [-23.93, 32.06]]],
    ['CDNGI_Imagery_25cm_MOSAIC_Limpopo_2024', 'Limpopo 2024 (25 cm)', [[-25.46, 26.39], [-22.09, 31.91]]],
    ['CDNGI_Imagery_25cm_MOSAIC_Gauteng_2024', 'Gauteng 2024 (25 cm)', [[-26.96, 27.14], [-25.09, 29.11]]],
    ['CDNGI_Imagery_25cm_MOSAIC_North_West_2021', 'North West 2021 (25 cm)', [[-28.16, 22.59], [-24.59, 28.31]]],
    ['CDNGI_Imagery_50cm_MOSAIC', 'National mosaic (50 cm, older)', [[-34.86, 16.44], [-22.09, 32.91]]]
  ];
  var ngiAerial = L.tileLayer.wms(NGI_WMS, {
    layers: NGI_MOSAICS[0][0], format: 'image/jpeg', version: '1.3.0', tileSize: 512, maxZoom: 22,
    bounds: L.latLngBounds(NGI_MOSAICS[0][2]), attribution: 'Aerial imagery ' + NGI_ATTR });
  var coct = L.tileLayer.wms(COCT_URL, {
    layers: 'Aerial Imagery_Aerial Imagery 2026Jan', format: 'image/jpeg', version: '1.3.0',
    tileSize: 512, maxZoom: 22, bounds: COCT_BOUNDS,
    attribution: 'Aerial imagery &copy; <a href="https://citymaps.capetown.gov.za/">City of Cape Town</a>' });

  var baseMaps = {
    'Open Street Map': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: OSM_ATTR, maxZoom: 22, maxNativeZoom: 19 }),
    'OpenTopoMap (contours)': L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
      attribution: OSM_ATTR + ', SRTM | Style &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)', maxZoom: 22, maxNativeZoom: 17 }),
    'Esri World Topo (fast)': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}', {
      attribution: 'Tiles &copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors, and the GIS user community', maxZoom: 22, maxNativeZoom: 19 }),
    'CD:NGI 50k Topo': L.tileLayer('https://htonl.dev.openstreetmap.org/ngi-tiles/tiles/50k/{z}/{x}/{-y}.png', { attribution: NGI_ATTR, minZoom: 4, maxZoom: 22, maxNativeZoom: 15 }),
    'CD:NGI 250k Topo': L.tileLayer('https://htonl.dev.openstreetmap.org/ngi-tiles/tiles/250k/{z}/{x}/{-y}.png', { attribution: NGI_ATTR, minZoom: 4, maxZoom: 22, maxNativeZoom: 12 }),
    'City of Cape Town aerial': coct,
    'Esri World Imagery (latest)': esriImagery,
    'Esri Wayback (pick date)': wayback,
    'Google Satellite': new FallbackTileLayer('https://{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', {
      subdomains: ['mt0', 'mt1', 'mt2', 'mt3'], maxZoom: 22, maxNativeZoom: 21, attribution: 'Imagery &copy; Google' }),
    'Bing Aerial': bingLayer(),
    'CD:NGI aerial (pick area)': ngiAerial,
    'CD:NGI aerial (older, OSM-ZA mirror)': L.tileLayer('https://{s}.aerial.openstreetmap.org.za/ngi-aerial/{z}/{x}/{y}.jpg', {
      attribution: NGI_ATTR, minZoom: 1, maxZoom: 22, maxNativeZoom: 19 })
  };

  var overlays = {
    'Hiking routes (Waymarked Trails)': L.tileLayer('https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png', {
      attribution: '<a href="https://hiking.waymarkedtrails.org">Waymarked Trails</a>', maxZoom: 22, maxNativeZoom: 18 }),
    'Hillshade (Esri, worldwide)': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}', {
      attribution: 'Hillshade &copy; Esri', maxZoom: 22, maxNativeZoom: 16, opacity: 0.5, className: 'blend-multiply' }),
    'OSM peaks & paths (my Mapbox overlay)': L.tileLayer('https://api.mapbox.com/styles/v1/akkedisi/cj6wf07ok92fv2rqr1zbvjzb4/tiles/256/{z}/{x}/{y}?access_token=pk.eyJ1IjoiYWtrZWRpc2kiLCJhIjoiY2o2d2VwdjBlMWpucjJxbDFlbzR1YTg5dSJ9.116Aq7uu6qkEfbnMbQr4xA', {
      attribution: '&copy; <a href="https://www.mapbox.com/about/maps/">Mapbox</a> ' + OSM_ATTR, maxZoom: 22, maxNativeZoom: 20 }),
    'Strava heatmap': stravaLayer(),
    'LiDAR hillshade 2 m (Cape Town)': L.tileLayer.wms(COCT_URL, {
      layers: 'Backdrops_CityMap Viewer_Hillshade_2m', format: 'image/png', version: '1.3.0', tileSize: 512,
      maxZoom: 22, bounds: COCT_BOUNDS, opacity: 0.6, className: 'blend-multiply',
      attribution: 'Hillshade &copy; City of Cape Town' })
  };

  var baseName = saved.base && baseMaps[saved.base] ? saved.base : 'Open Street Map';
  baseMaps[baseName].addTo(map);
  var layerControl = L.control.layers(baseMaps, overlays).addTo(map);
  map.on('baselayerchange', function (e) { saved.base = e.name; persist(); });
  L.control.scale({ imperial: false, maxWidth: 200 }).addTo(map);

  // 1:50k / 1:250k sheet indexes from the same repository
  [['sheet50k.json', '1:50k sheet index'], ['sheet250k.json', '1:250k sheet index']].forEach(function (s) {
    fetch(s[0]).then(function (r) { return r.json(); }).then(function (data) {
      layerControl.addOverlay(L.geoJson(data, {
        style: { color: 'black', weight: 2, fillOpacity: 0 },
        onEachFeature: function (f, layer) {
          var p = f.properties || {};
          layer.bindPopup('Sheet No: ' + (p.s || '?') + '<br>Edition: ' + (p.e || '?') + '<br>Year: ' + (p.y || '?'));
        }
      }), s[1]);
    }).catch(function () { /* optional layer */ });
  });

  // Strava global heatmap. The detailed tiles (to zoom 15) only load when you are logged in to Strava in this same
  // browser (Strava checks its own login cookies); otherwise the public low-detail tiles (to zoom 12) are enlarged.
  var stravaState = { auth: 'unknown', activity: saved.stravaActivity || 'all', color: saved.stravaColor || 'hot' };
  function stravaAuthUrl(c) {
    return 'https://content-a.strava.com/identified/globalheat/' + stravaState.activity + '/' + stravaState.color + '/' + c.z + '/' + c.x + '/' + c.y + '.png?v=19';
  }
  function stravaLayer() {
    var Layer = L.TileLayer.extend({
      onAdd: function (m) {
        L.TileLayer.prototype.onAdd.call(this, m);
        var self = this;
        if (stravaState.auth !== 'unknown') return;
        // one test tile tells whether this browser is logged in to Strava
        stravaState.auth = 'checking';
        var z = Math.min(12, m.getZoom()), pt = m.project(m.getCenter(), z).divideBy(256).floor();
        var probe = new Image();
        probe.onload = function () { stravaState.auth = 'ok'; self.redraw(); updateStravaNote(); };
        probe.onerror = function () { stravaState.auth = 'no'; updateStravaNote(); };
        probe.src = stravaAuthUrl({ x: pt.x, y: pt.y, z: z });
      },
      createTile: function (coords, done) {
        return fallbackTile(this, coords, done, {
          maxFallback: 10, minZoom: 2,
          urlAt: function (c) {
            if (stravaState.auth === 'ok') return c.z <= 15 ? stravaAuthUrl(c) : null;
            if (c.z > 12) return null;    // public tiles stop at zoom 12: enlarge those
            return 'https://heatmap-external-' + 'abc'.charAt((c.x + c.y) % 3) + '.strava.com/tiles/' + stravaState.activity + '/' +
              stravaState.color + '/' + c.z + '/' + c.x + '/' + c.y + '.png?px=256';
          }
        });
      }
    });
    return new Layer('', { maxZoom: 22, maxNativeZoom: 15, opacity: 0.8,
      attribution: 'Heatmap &copy; <a href="https://www.strava.com/maps/global-heatmap">Strava</a>' });
  }
  function updateStravaNote() {
    var el = $('strava-note'); if (!el) return;
    el.innerHTML = stravaState.auth === 'ok' ? 'Detailed heatmap (you are logged in to Strava).'
      : stravaState.auth === 'no' ? 'Showing the low-detail public heatmap. For full detail, <a href="https://www.strava.com/maps/global-heatmap" target="_blank" rel="noopener">log in on Strava\'s heatmap page</a> in this browser, then reload this page.'
      : '';
  }

  // Bing aerial uses quadkeys rather than x/y/z
  function bingLayer() {
    var BingLayer = FallbackTileLayer.extend({
      getTileUrl: function (c) {
        var q = '';
        for (var i = c.z; i > 0; i--) {
          var d = 0, m = 1 << (i - 1);
          if (c.x & m) d += 1;
          if (c.y & m) d += 2;
          q += d;
        }
        return 'https://ecn.t' + ((c.x + c.y) % 4) + '.tiles.virtualearth.net/tiles/a' + q + '.jpeg?g=1';
      }
    });
    // Bing answers "no imagery" with a small PNG placeholder instead of an error
    return new BingLayer('', { maxZoom: 22, maxNativeZoom: 21, attribution: 'Imagery &copy; Microsoft Bing',
      isBlank: function (b) { return b.type === 'image/png' && b.size < 4000; } });
  }

  // ---- City of Cape Town year picker ----
  var COCT_YEARS = ['2026Jan', '2025Jan', '2024', '2023Jan', '2022Jan', '2021Mar', '2020Jan', '2019Jan', '2018Feb',
    '2017Jan', '2016Jan', '2015Feb', '2013Dec', '2012Dec', '2011Dec', '2011Mar', '2009Nov', '2009Mar', '2008June',
    '2007Sep', '2007Jan', '2006May', '2005Feb', '2004July', '2003July', '2002Jan', '2000Apr', '1998May', '1997', '1996',
    '1995', '1994', '1992', '1988', '1987', '1986', '1984', '1983', '1982', '1981', '1980', '1971', '1969', '1968',
    '1958', '1953', '1945', '1938', '1935', '1926'];
  COCT_YEARS.forEach(function (y) {
    var o = document.createElement('option');
    o.value = y; o.textContent = y.replace(/^(\d{4})(.+)$/, '$1 ($2)');
    $('coct-year').appendChild(o);
  });
  $('coct-year').value = saved.coct && COCT_YEARS.indexOf(saved.coct) >= 0 ? saved.coct : COCT_YEARS[0];
  function applyCoct() {
    coct.setParams({ layers: 'Aerial Imagery_Aerial Imagery ' + $('coct-year').value });
    saved.coct = $('coct-year').value; persist();
  }
  $('coct-year').onchange = function () { applyCoct(); if (!map.hasLayer(coct)) switchBase(coct); };
  applyCoct();

  // ---- CD:NGI mosaic picker ----
  NGI_MOSAICS.forEach(function (m) {
    var o = document.createElement('option'); o.value = m[0]; o.textContent = m[1]; $('ngi-mosaic').appendChild(o);
  });
  function ngiEntry(id) { for (var i = 0; i < NGI_MOSAICS.length; i++) if (NGI_MOSAICS[i][0] === id) return NGI_MOSAICS[i]; return NGI_MOSAICS[0]; }
  $('ngi-mosaic').value = ngiEntry(saved.ngi)[0];
  function applyNgi() {
    var m = ngiEntry($('ngi-mosaic').value);
    ngiAerial.options.bounds = L.latLngBounds(m[2]);
    ngiAerial.setParams({ layers: m[0] });
    saved.ngi = m[0]; persist();
  }
  $('ngi-mosaic').onchange = function () {
    applyNgi();
    if (!map.hasLayer(ngiAerial)) switchBase(ngiAerial);
    var m = ngiEntry(this.value);
    if (!L.latLngBounds(m[2]).contains(map.getCenter())) map.fitBounds(m[2]);
  };
  applyNgi();

  // ---- Strava heatmap options ----
  $('strava-activity').value = stravaState.activity;
  $('strava-activity').onchange = function () {
    stravaState.activity = saved.stravaActivity = this.value; persist();
    var l = overlays['Strava heatmap'];
    if (!map.hasLayer(l)) l.addTo(map); else l.redraw();
  };

  // ---- Esri Wayback release picker ----
  var waybackReleases = [];
  fetch('https://s3-us-west-2.amazonaws.com/config.maptiles.arcgis.com/waybackconfig.json')
    .then(function (r) { return r.json(); })
    .then(function (cfg) {
      waybackReleases = Object.keys(cfg).map(function (k) {
        var c = cfg[k], m = /(\d{4}-\d{2}-\d{2})/.exec(c.itemTitle);
        return { id: k, date: m ? m[1] : c.itemTitle, url: c.itemURL.replace('{level}', '{z}').replace('{row}', '{y}').replace('{col}', '{x}'), meta: c.metadataLayerUrl };
      }).sort(function (a, b) { return a.date < b.date ? 1 : -1; });
      var sel = $('wayback'); sel.innerHTML = '';
      waybackReleases.forEach(function (r) {
        var o = document.createElement('option'); o.value = r.id; o.textContent = r.date; sel.appendChild(o);
      });
      if (saved.wayback && cfg[saved.wayback]) sel.value = saved.wayback;
      applyWayback();
    }).catch(function () { $('wayback').innerHTML = '<option>Unavailable</option>'; });
  function currentWayback() {
    var id = $('wayback').value;
    for (var i = 0; i < waybackReleases.length; i++) if (waybackReleases[i].id === id) return waybackReleases[i];
    return null;
  }
  function applyWayback() {
    var r = currentWayback(); if (!r) return;
    wayback.setUrl(r.url); saved.wayback = r.id; persist();
  }
  $('wayback').onchange = function () { applyWayback(); if (!map.hasLayer(wayback)) switchBase(wayback); };

  function switchBase(layer) {
    Object.keys(baseMaps).forEach(function (k) { if (map.hasLayer(baseMaps[k]) && baseMaps[k] !== layer) map.removeLayer(baseMaps[k]); });
    layer.addTo(map);
    Object.keys(baseMaps).forEach(function (k) { if (baseMaps[k] === layer) saved.base = k; });
    persist();
  }

  // "Show panel" button when the sidebar is hidden
  var ShowSb = L.Control.extend({
    options: { position: 'topleft' },
    onAdd: function () {
      var b = L.DomUtil.create('button', 'show-sb');
      b.innerHTML = '&#x2630;'; b.title = 'Show panel'; b.style.display = 'none';
      L.DomEvent.disableClickPropagation(b);
      b.onclick = function () { toggleSidebar(true); };
      this._b = b; return b;
    }
  });
  var showSb = new ShowSb().addTo(map);
  function toggleSidebar(show) {
    $('app').classList.toggle('sb-hidden', !show);
    showSb._b.style.display = show ? 'none' : 'block';
    setTimeout(function () { map.invalidateSize(); drawChart(); }, 50);
  }
  $('sb-toggle').onclick = function () { toggleSidebar(false); };
  if (window.innerWidth < 700) toggleSidebar(false);

  // Locate me
  var Locate = L.Control.extend({
    options: { position: 'topleft' },
    onAdd: function () {
      var b = L.DomUtil.create('button', 'show-sb');
      b.innerHTML = '&#x2316;'; b.title = 'Go to my location';
      L.DomEvent.disableClickPropagation(b);
      b.onclick = function () { map.locate({ setView: true, maxZoom: 16 }); };
      return b;
    }
  });
  new Locate().addTo(map);
  var locMarker = null;
  map.on('locationfound', function (e) {
    if (locMarker) map.removeLayer(locMarker);
    locMarker = L.circle(e.latlng, { radius: e.accuracy, weight: 1 }).addTo(map);
  });
  map.on('locationerror', function (e) { toast('Location unavailable: ' + e.message); });

  $('tm-calibrate').onclick = function () { calibrate(lines); };
  document.querySelectorAll('.pp-view button').forEach(function (b) {
    b.onclick = function () {
      saved.ppView = b.dataset.v; persist();
      if ($('profile-panel').classList.contains('collapsed')) $('pp-toggle').click(); else drawChart();
    };
  });
  $('pp-cmp').value = saved.cmpMode || 'effort';
  $('pp-cmp').onchange = function () { saved.cmpMode = this.value; persist(); drawChart(); };
  // ---- time-estimate settings (wired up once the whole script has run: timeCfg is defined further down) ----
  setTimeout(function () {
    var ids = { method: 'tm-method', flat: 'tm-flat', climb: 'tm-climb', desc: 'tm-desc', factor: 'tm-factor', rest: 'tm-rest', stops: 'tm-stops',
                rough: 'tm-rough', bundu: 'tm-bundu', up: 'tm-up', down: 'tm-down' };
    function show() {
      Object.keys(ids).forEach(function (k) { var o = document.querySelector('output[for=' + ids[k] + ']'); if (o) o.textContent = (/factor|rough|bundu/.test(k) ? '\u00d7' : k === 'climb' || k === 'desc' ? '+' : '') + $(ids[k]).value; });
      $('tm-climb-row').style.display = $('tm-desc-row').style.display = timeCfg.method === 'tobler' || timeCfg.method === 'din' ? 'none' : '';
      $('tm-up-row').style.display = $('tm-down-row').style.display = timeCfg.method === 'din' ? '' : 'none';
      $('tm-summary').textContent = timeSummary();
    }
    Object.keys(ids).forEach(function (k) {
      var el = $(ids[k]); el.value = k === 'climb' ? climbMinutes(timeCfg.climb) : timeCfg[k];
      el.addEventListener('input', function () {
        timeCfg[k] = k === 'method' ? el.value : k === 'climb' ? 6000 / Math.max(0.5, +el.value) : +el.value;
        saved.timeCfg = timeCfg; show();
        if (prof) { renderStats(); if (sel) showSelection(); }
        drawChart();        // walked-vs-estimate lines and the Speed vs slope model follow the new settings
        Planner.emit('timecfg', timeCfg);
      });
      el.addEventListener('change', persist);
    });
    show();
  }, 0);

  // ---- foldable sidebar sections (remembered) ----
  (function () {
    var KEY = 'planner.folded', folded = [];
    try { folded = JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { folded = []; }
    // one listener for every section, also ones the feature modules add later
    document.querySelectorAll('#sidebar section[id]').forEach(function (sec) { if (folded.indexOf(sec.id) >= 0) sec.classList.add('collapsed'); });
    $('sidebar').addEventListener('click', function (e) {
      var h = e.target.closest && e.target.closest('#sidebar section[id] > h3');
      if (!h) return;
      h.parentNode.classList.toggle('collapsed');
      folded = Array.prototype.map.call(document.querySelectorAll('#sidebar section.collapsed[id]'), function (x) { return x.id; });
      try { localStorage.setItem(KEY, JSON.stringify(folded)); } catch (e2) { /* ignore */ }
    });
    // sections added later start folded if they were folded last time
    Planner_foldedAtStart = folded;
    // every fold (<details id=...>) in the sidebar remembers whether it was open, also folds the modules add later
    var OKEY = 'planner.open', opened = {};
    try { opened = JSON.parse(localStorage.getItem(OKEY)) || {}; } catch (e) { opened = {}; }
    if (localStorage.getItem('planner.rsOpen') === '1' && opened['route-settings'] === undefined) opened['route-settings'] = true;
    Planner_openState = opened;
    document.querySelectorAll('#sidebar details[id]').forEach(function (d) { if (opened[d.id] !== undefined) d.open = opened[d.id]; });
    $('sidebar').addEventListener('toggle', function (e) {
      var d = e.target; if (!d.id || d.tagName !== 'DETAILS' || d.dataset.restoring) return;
      opened[d.id] = d.open;
      try { localStorage.setItem(OKEY, JSON.stringify(opened)); } catch (e2) { /* ignore */ }
    }, true);
  })();

  // ======================================================================
  //  Helpers
  // ======================================================================
  var toastTimer;
  function toast(msg, ms) {
    var t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, ms || 4000);
  }
  var R = 6371008.8, RAD = Math.PI / 180;
  function dist(a, b) {
    var dLat = (b[0] - a[0]) * RAD, dLng = (b[1] - a[1]) * RAD;
    var s = Math.sin(dLat / 2), t = Math.sin(dLng / 2);
    var h = s * s + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * t * t;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function ll(p) { return [p.lat, p.lng]; }
  // Terrain marks: pts[i][2] = 'r' (rough) or 'b' (bundu bashing) marks the stretch from point i to point i+1.
  /** ll(), keeping the terrain mark of the point it replaces. */
  function llk(p, old) { var q = ll(p); if (old && old[2]) q.push(old[2]); return q; }
  var TERRAIN = { r: 'Rough', b: 'Bundu bashing' };
  function terrainFactor(k, cfg) { cfg = cfg || timeCfg; return k === 'b' ? cfg.bundu || 2.5 : k === 'r' ? cfg.rough || 1.5 : 1; }
  /** Copy of a point with the given terrain mark ('' = normal path). */
  function withTerrain(q, k) { var o = [q[0], q[1]]; if (k) o.push(k); return o; }
  function fmtKm(m) { return m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(m < 10000 ? 2 : 1) + ' km'; }
  function fmtTime(h) { var hh = Math.floor(h), mm = Math.round((h - hh) * 60); if (mm === 60) { hh++; mm = 0; } return hh + 'h' + (mm < 10 ? '0' : '') + mm; }
  function dms(v, pos, neg) {
    var s = v < 0 ? neg : pos; v = Math.abs(v);
    var d = Math.floor(v), mf = (v - d) * 60, m = Math.floor(mf), sec = (mf - m) * 60;
    if (sec >= 59.95) { sec = 0; m++; } if (m === 60) { m = 0; d++; }
    return d + '°' + (m < 10 ? '0' : '') + m + '′' + (sec < 10 ? '0' : '') + sec.toFixed(1) + '″' + s;
  }
  function escapeXml(s) { return String(s).replace(/[<>&"']/g, function (c) { return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]; }); }

  /** Parse "-33.95, 18.42", "33.95S 18.42E", "33°57'12\"S 18°25'1\"E", "33 57 12 S 18 25 01 E". */
  function parseCoord(text) {
    var s = text.trim().toUpperCase().replace(/[°º˚'’′"”″,;]/g, ' ').replace(/\s+/g, ' ');
    var m = /^([NS])?\s*([-+]?[\d.]+(?: [\d.]+){0,2})\s*([NS])?\s+([EW])?\s*([-+]?[\d.]+(?: [\d.]+){0,2})\s*([EW])?$/.exec(s);
    if (!m) return null;
    function val(numStr, h1, h2, negH) {
      var p = numStr.split(' ').map(Number), v = Math.abs(p[0]) + (p[1] || 0) / 60 + (p[2] || 0) / 3600;
      var neg = p[0] < 0 || numStr.charAt(0) === '-' || h1 === negH || h2 === negH;
      return neg ? -v : v;
    }
    var lat = val(m[2], m[1], m[3], 'S'), lng = val(m[5], m[4], m[6], 'W');
    if (isNaN(lat) || isNaN(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return [lat, lng];
  }

  // ======================================================================
  //  Elevation from Terrarium terrain tiles (AWS open data)
  // ======================================================================
  var DEM_Z = 13, tileCache = {};
  // Terrarium tiles are decoded straight from the PNG bytes, NOT through a canvas: several browsers (Brave, Firefox
  // with fingerprinting protection, Safari in some modes) add random noise to canvas reads, and in this encoding a
  // change of 1 in the red channel is 256 m of height.
  function inflate(bytes) {
    var ds = new DecompressionStream('deflate');   // zlib stream, as PNG uses
    return new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer().then(function (b) { return new Uint8Array(b); });
  }
  function decodePng(buf) {
    var d = new Uint8Array(buf), dv = new DataView(buf), pos = 8, w = 0, h = 0, ct = 0, bd = 0, idat = [], total = 0;
    if (d[1] !== 0x50 || d[2] !== 0x4E || d[3] !== 0x47) return Promise.reject(new Error('not a PNG'));
    while (pos < d.length) {
      var len = dv.getUint32(pos), type = String.fromCharCode(d[pos + 4], d[pos + 5], d[pos + 6], d[pos + 7]);
      if (type === 'IHDR') { w = dv.getUint32(pos + 8); h = dv.getUint32(pos + 12); bd = d[pos + 16]; ct = d[pos + 17]; if (d[pos + 20]) return Promise.reject(new Error('interlaced PNG')); }
      else if (type === 'IDAT') { idat.push(d.subarray(pos + 8, pos + 8 + len)); total += len; }
      else if (type === 'IEND') break;
      pos += 12 + len;
    }
    if (bd !== 8 || (ct !== 2 && ct !== 6)) return Promise.reject(new Error('unsupported PNG type'));
    var all = new Uint8Array(total), o = 0;
    idat.forEach(function (c) { all.set(c, o); o += c.length; });
    return inflate(all).then(function (raw) {
      var bpp = ct === 6 ? 4 : 3, stride = w * bpp, out = new Uint8Array(h * stride), prev = new Uint8Array(stride);
      for (var y = 0, p = 0; y < h; y++) {
        var f = raw[p++], row = out.subarray(y * stride, (y + 1) * stride);
        for (var x = 0; x < stride; x++) {
          var v = raw[p++], a = x >= bpp ? row[x - bpp] : 0, b = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
          if (f === 1) v += a;
          else if (f === 2) v += b;
          else if (f === 3) v += (a + b) >> 1;
          else if (f === 4) { var pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c); }
          row[x] = v & 255;
        }
        prev = row;
      }
      return { w: w, h: h, bpp: bpp, data: out };
    });
  }
  function decodeViaCanvas(blob) {   // fallback for browsers without DecompressionStream
    return createImageBitmap(blob).then(function (bmp) {
      var c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
      var g = c.getContext('2d'); g.drawImage(bmp, 0, 0);
      return { w: bmp.width, h: bmp.height, bpp: 4, data: g.getImageData(0, 0, bmp.width, bmp.height).data, canvas: true };
    });
  }
  /** Replace single pixels that stick out from all 8 neighbours by more than 40 m (canvas noise in the fallback). */
  function despike(e) {
    for (var y = 1; y < 255; y++) for (var x = 1; x < 255; x++) {
      var i = y * 256 + x, v = e[i], lo = Infinity, hi = -Infinity, nb = [];
      for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        var n = e[i + dy * 256 + dx]; nb.push(n); if (n < lo) lo = n; if (n > hi) hi = n;
      }
      if (v > hi + 40 || v < lo - 40) { nb.sort(function (a, b) { return a - b; }); e[i] = (nb[3] + nb[4]) / 2; }
    }
  }
  function demTile(x, y) { return demTileZ(DEM_Z, x, y); }
  var demOtherZ = {};
  /** Terrarium tile z/x/y as a promise; the promise gets .data (Float32Array 256x256 heights, or null) when loaded. */
  function demTileZ(z, x, y) {
    var cache = z === DEM_Z ? tileCache : demOtherZ, key = z === DEM_Z ? x + '/' + y : z + '/' + x + '/' + y;
    if (!cache[key]) {
      var url = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/' + z + '/' + x + '/' + y + '.png';
      var p = fetch(url).then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }).then(function (buf) {
        return (typeof DecompressionStream === 'function' ? decodePng(buf) : Promise.reject(new Error('no DecompressionStream')))
          .catch(function () { return decodeViaCanvas(new Blob([buf], { type: 'image/png' })); });
      }).then(function (img) {
        var e = new Float32Array(65536), d = img.data, bpp = img.bpp;
        for (var i = 0; i < 65536; i++) e[i] = d[i * bpp] * 256 + d[i * bpp + 1] + d[i * bpp + 2] / 256 - 32768;
        if (img.canvas) despike(e);
        p.data = e; return e;
      }).catch(function () { p.data = null; return null; });
      cache[key] = p;
    }
    return cache[key];
  }
  function demPixel(lat, lng) {
    var n = Math.pow(2, DEM_Z) * 256, s = Math.sin(lat * RAD);
    return [(lng + 180) / 360 * n - 0.5, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n - 0.5];
  }
  function tilesFor(lat, lng) {
    var p = demPixel(lat, lng), x0 = Math.floor(p[0]), y0 = Math.floor(p[1]), out = {};
    [[x0, y0], [x0 + 1, y0], [x0, y0 + 1], [x0 + 1, y0 + 1]].forEach(function (q) { out[(q[0] >> 8) + '/' + (q[1] >> 8)] = [q[0] >> 8, q[1] >> 8]; });
    return out;
  }
  function rawPx(px, py) {
    var t = tileCache[(px >> 8) + '/' + (py >> 8)];
    if (!t || !t.data) return NaN;
    return t.data[(py & 255) * 256 + (px & 255)];
  }
  /** Synchronous bilinear lookup; NaN if the tiles are not loaded yet. */
  function elevSync(lat, lng) {
    var p = demPixel(lat, lng), x0 = Math.floor(p[0]), y0 = Math.floor(p[1]), fx = p[0] - x0, fy = p[1] - y0;
    var a = rawPx(x0, y0), b = rawPx(x0 + 1, y0), c = rawPx(x0, y0 + 1), d = rawPx(x0 + 1, y0 + 1);
    return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
  }
  function loadDem(points) {
    var need = {};
    points.forEach(function (p) { var t = tilesFor(p[0], p[1]); for (var k in t) need[k] = t[k]; });
    return Promise.all(Object.keys(need).map(function (k) { return demTile(need[k][0], need[k][1]); }));
  }

  // ======================================================================
  //  Track state
  // ======================================================================
  var pts = Array.isArray(saved.pts) ? saved.pts : [];
  var undoStack = [], redoStack = [];
  var mode = saved.mode || 'route';
  $('plan-name').value = saved.name || '';
  if (saved.profile) $('profile').value = saved.profile;
  $('profile').onchange = persist;
  $('sac-max').value = saved.sacMax || '3';
  function updateSacBox() {
    var hk = $('profile').value === 'hiking-mountain';
    $('sac-max').disabled = !hk;
    ['climb-on', 'climb-up', 'climb-down', 'climb-cut'].forEach(function (id) { $(id).disabled = !hk || (id !== 'climb-on' && !$('climb-on').checked); });
  }
  var climbSaved = saved.climb || {};
  $('climb-on').checked = !!climbSaved.on;
  if (climbSaved.up !== undefined) $('climb-up').value = climbSaved.up;
  if (climbSaved.down !== undefined) $('climb-down').value = climbSaved.down;
  if (climbSaved.cut !== undefined) $('climb-cut').value = climbSaved.cut;
  // slider values and the one-line summary of the routing settings
  function showSliderValues() { ['climb-up', 'climb-down', 'climb-cut'].forEach(function (id) { var o = document.querySelector('output[for=' + id + ']'); if (o) o.textContent = $(id).value; }); }
  function updateRouteSummary() {
    var parts = [], hk = $('profile').value === 'hiking-mountain';
    if (hk) parts.push('max T' + $('sac-max').value);
    if (hk && $('climb-on').checked) parts.push('climb \u00d7' + $('climb-up').value);
    if ($('allow-private').checked) parts.push('private paths');
    if (!$('use-lidar').checked) parts.push('no LiDAR');
    $('rs-summary').textContent = parts.join(' \u00b7 ');
  }
  ['climb-up', 'climb-down', 'climb-cut'].forEach(function (id) { $(id).addEventListener('input', function () { showSliderValues(); updateRouteSummary(); }); });
  ['profile', 'sac-max', 'allow-private', 'use-lidar', 'climb-on'].forEach(function (id) { $(id).addEventListener('change', updateRouteSummary); });
  setTimeout(function () { showSliderValues(); updateRouteSummary(); }, 0);
  ['climb-on', 'climb-up', 'climb-down', 'climb-cut'].forEach(function (id) {
    $(id).addEventListener('change', function () {
      saved.climb = { on: $('climb-on').checked, up: +$('climb-up').value, down: +$('climb-down').value, cut: +$('climb-cut').value };
      persist(); updateSacBox();
    });
  });
  $('sac-max').onchange = function () { saved.sacMax = this.value; persist(); };
  $('profile').addEventListener('change', updateSacBox); updateSacBox();
  $('allow-private').checked = !!saved.allowPrivate;
  $('allow-private').onchange = function () { saved.allowPrivate = this.checked; persist(); };
  $('plan-name').onchange = function () { persist(); renderLines(); };

  function snapshot() {
    undoStack.push(JSON.stringify(pts));
    if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
  }
  function undo() { if (!undoStack.length) return; redoStack.push(JSON.stringify(pts)); pts = JSON.parse(undoStack.pop()); changed(); }
  function redo() { if (!redoStack.length) return; undoStack.push(JSON.stringify(pts)); pts = JSON.parse(redoStack.pop()); changed(); }

  var casing = L.polyline([], { color: '#fff', weight: 7, opacity: 0.8, interactive: false }).addTo(map);
  var line = L.polyline([], { color: '#c2185b', weight: 4, opacity: 0.95 }).addTo(map);
  // terrain marks are drawn in a pane under the lines: grey ticks sticking out on both sides, the line keeps its colour
  map.createPane('terrainPane'); map.getPane('terrainPane').style.zIndex = 395; map.getPane('terrainPane').style.pointerEvents = 'none';
  var terrainLayer = L.layerGroup().addTo(map);
  /** Rough / bundu-bashing stretches of the line being edited: tick marks across the line (dense = bundu, sparse = rough). */
  function renderTerrain() {
    terrainLayer.clearLayers();
    if (typeof activeHidden === 'function' && activeHidden()) return;
    var run = null, flush = function () {
      if (run && run.p.length > 1) L.polyline(run.p, { pane: 'terrainPane', color: '#333', weight: run.k === 'b' ? 17 : 15, opacity: 0.75,
        dashArray: run.k === 'b' ? '2 4' : '2 11', lineCap: 'butt', interactive: false }).addTo(terrainLayer);
      run = null;
    };
    for (var i = 0; i < pts.length - 1; i++) {
      var k = pts[i][2] || '';
      if (run && run.k !== k) flush();
      if (k) { if (!run) run = { k: k, p: [pts[i]] }; run.p.push(pts[i + 1]); }
    }
    flush();
  }
  var selLine = L.polyline([], { color: '#1565c0', weight: 6, opacity: 0.9, interactive: false }).addTo(map);
  var pendingLine = L.polyline([], { color: '#c2185b', weight: 3, dashArray: '6 6', interactive: false }).addTo(map);
  var handles = L.layerGroup().addTo(map);

  function changed(opts) {
    if (!(opts && opts.keepSel)) clearPointSel(true);
    line.setLatLngs(pts); casing.setLatLngs(pts);
    renderHandles();
    updateButtons();
    persist();
    if (!(opts && opts.keepProfile)) computeProfile();
    Planner.emit('changed', pts);
  }
  function updateButtons() {
    $('undo').disabled = !undoStack.length;
    $('redo').disabled = !redoStack.length;
    $('export').disabled = $('reverse').disabled = pts.length < 2;
    $('clear').disabled = !pts.length;
  }

  // ---- handles ----
  var MAX_HANDLES = 400;
  function icon(cls, size) { return L.divIcon({ className: cls, iconSize: [size, size] }); }
  var ICONS = { v: icon('vtx', 10), vSel: icon('vtx vtx-sel', 12), mid: icon('vtx-mid', 8), start: icon('vtx-start', 14), end: icon('vtx-end', 14) };

  function renderHandles() {
    handles.clearLayers();
    renderTerrain();
    if (activeHidden()) { if (selMarks) selMarks.clearLayers(); setHint('The line you are editing is hidden: tick it in the Lines list to see and edit it.'); return; }
    if (!pts.length) { setHint(); return; }
    var b = map.getBounds().pad(0.25), vis = [];
    for (var i = 0; i < pts.length; i++) if (b.contains(pts[i])) vis.push(i);
    var showAll = vis.length <= MAX_HANDLES;
    if (showAll) {
      var lastShown = null;
      vis.forEach(function (i) {
        // skip handles crowded within ~14 px of the previous one (routed paths are dense); zoom in to reach them
        var px = map.latLngToLayerPoint(pts[i]);
        var isSel = pointSel.has(i);
        if (i !== 0 && i !== pts.length - 1 && (isSel || !lastShown || lastShown.distanceTo(px) >= 14)) { addVertex(i, isSel ? ICONS.vSel : ICONS.v); lastShown = px; }
        if (i + 1 < pts.length) {
          var a = map.latLngToLayerPoint(pts[i]), c = map.latLngToLayerPoint(pts[i + 1]);
          if (a.distanceTo(c) > 28) addMid(i);
        }
      });
    }
    addVertex(0, ICONS.start);
    if (pts.length > 1) addVertex(pts.length - 1, ICONS.end);
    renderPointSel();
    setHint(!showAll ? 'Zoom in to see and drag individual points.' : '');
  }
  function addVertex(i, ic) {
    var m = L.marker(pts[i], { icon: ic, draggable: true, keyboard: false, autoPan: true, bubblingMouseEvents: false }).addTo(handles);
    var group = null;   // when dragging a selected point, all selected points move together
    m.on('dragstart', function () {
      snapshot();
      if (pointSel.has(i) && pointSel.size > 1) {
        group = { start: map.latLngToLayerPoint(pts[i]), orig: {} };
        pointSel.forEach(function (j) { group.orig[j] = map.latLngToLayerPoint(pts[j]); });
      } else group = null;
    });
    m.on('drag', function (e) {
      if (group) {
        var d = map.latLngToLayerPoint(e.latlng).subtract(group.start);
        pointSel.forEach(function (j) { pts[j] = llk(map.layerPointToLatLng(group.orig[j].add(d)), pts[j]); });
        renderPointSel(true);
      } else pts[i] = llk(e.latlng, pts[i]);
      line.setLatLngs(pts); casing.setLatLngs(pts);
    });
    m.on('dragend', function () { changed(group ? { keepSel: true } : null); group = null; });
    m.on('contextmenu', function (e) { L.DomEvent.preventDefault(e.originalEvent); L.DomEvent.stop(e); pointMenu(i, e.originalEvent); });
    m.on('click', function (e) {
      L.DomEvent.stop(e);
      if (measure.active) { addMeasurePoint(L.latLng(pts[i])); return; }
      pointMenu(i, e.originalEvent);
    });
  }
  function addMid(i) {
    var mid = withTerrain([(pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2], pts[i][2]);
    var m = L.marker(mid, { icon: ICONS.mid, draggable: true, keyboard: false, bubblingMouseEvents: false }).addTo(handles);
    m.on('dragstart', function () { snapshot(); pts.splice(i + 1, 0, mid); });
    m.on('drag', function (e) { pts[i + 1] = llk(e.latlng, pts[i]); line.setLatLngs(pts); casing.setLatLngs(pts); });
    m.on('dragend', function () { changed(); });
    m.on('click', function (e) { L.DomEvent.stop(e); });
  }
  function deletePoint(i) {
    snapshot(); pts.splice(i, 1); map.closePopup(); changed();
  }
  var menuRing = null;
  function pointMenu(i, ev) {
    if (menuRing) map.removeLayer(menuRing);
    menuRing = L.circleMarker(pts[i], { radius: 11, color: '#000', weight: 3, fill: false, interactive: false, className: 'menu-ring' }).addTo(map);
    var p = pts[i], e = elevSync(p[0], p[1]), many = pointSel.size > 1 && pointSel.has(i);
    var items = [
      many ? { label: 'Delete the ' + pointSel.size + ' selected points', icon: '✕', action: deleteSelected }
           : { label: 'Delete this point', icon: '✕', action: function () { deletePoint(i); } },
      { label: 'Delete everything before this point', icon: '⇤', disabled: i === 0, action: function () { snapshot(); pts.splice(0, i); changed(); } },
      { label: 'Delete everything after this point', icon: '⇥', disabled: i === pts.length - 1, action: function () { snapshot(); pts.splice(i + 1); changed(); } },
      { label: 'Make this the start (loop)', icon: '⟲', disabled: i === 0 || i === pts.length - 1, action: function () { snapshot(); pts = pts.slice(i).concat(pts.slice(1, i + 1)); changed(); } },
      'sep',
      { label: 'Measure distance from here', icon: '📏', action: function () { startMeasure(L.latLng(p)); } },
      { label: 'Copy coordinates', icon: '📋', action: function () { copyText(p[0].toFixed(6) + ', ' + p[1].toFixed(6)); } }
    ];
    (Planner.pointMenuItems || []).forEach(function (fn) { var more = fn(p, i); if (more && more.length) { items.push('sep'); items.push.apply(items, more); } });
    showMenu(ev, 'Point ' + (i + 1) + ' of ' + pts.length + (isNaN(e) ? '' : ' · ' + Math.round(e) + ' m'), items);
  }
  map.on('moveend', function () { renderHandles(); persist(); });

  // ---- selecting several points: Ctrl+drag a box (Cmd on a Mac); Ctrl+Shift+drag adds. Shift+drag stays box zoom ----
  var pointSel = new Set(), suppressClick = false;
  var selMarks = L.layerGroup().addTo(map);
  function renderPointSel(fast) {
    selMarks.clearLayers();
    if (!pointSel.size) { $('sel-bar').hidden = true; removeMoveHandle(); return; }
    pointSel.forEach(function (j) {
      if (pts[j]) L.circleMarker(pts[j], { radius: 4.5, color: '#333', weight: 1.5, fillColor: '#ffd600', fillOpacity: 1, interactive: false }).addTo(selMarks);
    });
    // the selected stretches of the line (runs of consecutive selected points), drawn in yellow under the dots
    var idxs = Array.from(pointSel).sort(function (a, b) { return a - b; }), run = [];
    var flush = function () {
      if (run.length > 1) {
        var seg = run.map(function (j) { return pts[j]; });
        L.polyline(seg, { color: '#ffd600', weight: 4, opacity: 0.75, interactive: false }).addTo(selMarks);
      }
      run = [];
    };
    idxs.forEach(function (j) { if (run.length && j !== run[run.length - 1] + 1) flush(); run.push(j); });
    flush();
    selMarks.eachLayer(function (lay) { if (lay instanceof L.CircleMarker && lay.bringToFront) lay.bringToFront(); });
    if (fast) return;
    placeMoveHandle();
    if (map.keyboard) map.keyboard.disable();
    var idx = Array.from(pointSel).sort(function (a, b) { return a - b; });
    $('sel-count').textContent = pointSel.size + ' point' + (pointSel.size > 1 ? 's' : '') + ' selected';
    var span = idx[idx.length - 1] - idx[0] >= 1;
    $('sel-pts-straight').disabled = $('sel-pts-route').disabled = $('sel-pts-terrain').disabled = !span;
    $('sel-pts-terrain').options[2].text = 'Rough ×' + timeCfg.rough; $('sel-pts-terrain').options[3].text = 'Bundu bashing ×' + timeCfg.bundu;
    $('sel-bar').hidden = false;
  }
  // ---- moving the selection: a handle in its middle, or the arrow keys ----
  var moveHandle = null, moveDrag = null;
  function selCentre() {
    var la = 0, ln = 0, n = 0;
    pointSel.forEach(function (j) { if (pts[j]) { la += pts[j][0]; ln += pts[j][1]; n++; } });
    return n ? [la / n, ln / n] : null;
  }
  function removeMoveHandle() { if (moveHandle) { map.removeLayer(moveHandle); moveHandle = null; } }
  function placeMoveHandle() {
    var c = selCentre();
    if (!c || pointSel.size < 2) { removeMoveHandle(); return; }
    if (!moveHandle) {
      moveHandle = L.marker(c, { icon: L.divIcon({ className: 'move-handle', html: '\u2725', iconSize: [26, 26] }), draggable: true, keyboard: false,
                                 bubblingMouseEvents: false, title: 'Drag to move the selected points' }).addTo(map);
      moveHandle.on('dragstart', function () {
        snapshot();
        moveDrag = { start: map.latLngToLayerPoint(moveHandle.getLatLng()), orig: {} };
        pointSel.forEach(function (j) { moveDrag.orig[j] = map.latLngToLayerPoint(pts[j]); });
      });
      moveHandle.on('drag', function () {
        var d = map.latLngToLayerPoint(moveHandle.getLatLng()).subtract(moveDrag.start);
        pointSel.forEach(function (j) { pts[j] = llk(map.layerPointToLatLng(moveDrag.orig[j].add(d)), pts[j]); });
        line.setLatLngs(pts); casing.setLatLngs(pts); renderPointSel(true);
      });
      moveHandle.on('dragend', function () { moveDrag = null; changed({ keepSel: true }); });
      moveHandle.on('click contextmenu', function (e) { L.DomEvent.stop(e); });
    } else if (!moveDrag) moveHandle.setLatLng(c);
  }
  /** Move the selected points by (dx, dy) screen pixels. */
  function nudgeSelection(dx, dy) {
    if (!pointSel.size) return;
    if (!nudgeSelection.pending) snapshot();          // one undo step per burst of key presses
    clearTimeout(nudgeSelection.pending);
    nudgeSelection.pending = setTimeout(function () { nudgeSelection.pending = null; changed({ keepSel: true }); }, 400);
    pointSel.forEach(function (j) { pts[j] = llk(map.layerPointToLatLng(map.latLngToLayerPoint(pts[j]).add([dx, dy])), pts[j]); });
    line.setLatLngs(pts); casing.setLatLngs(pts); renderPointSel(true); placeMoveHandle();
  }
  function clearPointSel(silent) {
    if (!pointSel.size) return;
    pointSel.clear(); removeMoveHandle();
    if (map.keyboard) map.keyboard.enable();
    if (!silent) renderHandles(); else { selMarks.clearLayers(); $('sel-bar').hidden = true; }
  }
  function deleteSelected() {
    if (!pointSel.size) return;
    snapshot();
    pts = pts.filter(function (_, j) { return !pointSel.has(j); });
    changed();
  }
  /** Replace the points strictly between the first and last selected point with a straight or routed line. */
  function replaceSelectedSpan(route) {
    var idx = Array.from(pointSel).sort(function (a, b) { return a - b; });
    var i0 = idx[0], i1 = idx[idx.length - 1];
    if (i1 <= i0) return;
    var A = pts[i0], B = pts[i1];
    var go = function (middle) { snapshot(); pts = pts.slice(0, i0 + 1).concat(middle, pts.slice(i1)); changed(); };
    if (!route) { go([]); return; }
    toast('Routing…', 15000);
    brouter(A, B).then(function (c) {
      if (c.warning) toast(c.warning, 8000); else $('toast').hidden = true;
      go(c.slice(0, -1).filter(function (q) { return dist(q, A) > 0.5; }));
    }).catch(function (err) { toast('No route found: ' + err.message, 6000); });
  }
  $('sel-pts-del').onclick = deleteSelected;
  $('sel-pts-straight').onclick = function () { replaceSelectedSpan(false); };
  $('sel-pts-route').onclick = function () { replaceSelectedSpan(true); };
  $('sel-pts-clear').onclick = function () { clearPointSel(); };
  $('sel-pts-terrain').onchange = function () {
    var v = this.value; this.value = '';
    var idx = Array.from(pointSel).sort(function (a, b) { return a - b; });
    if (!v || idx.length < 2) return;
    var k = v === '-' ? '' : v, np = pts.slice();
    snapshot(); markSegments(np, idx[0], idx[idx.length - 1] - 1, k); pts = np; changed();
    toast(k ? TERRAIN[k] + ' marked between the first and last selected point (×' + terrainFactor(k) + ' in the time estimate).' : 'Marked as normal path.', 4000);
  };

  (function boxSelect() {
    var el = map.getContainer(), start = null, rect = null, additive = false;
    el.addEventListener('mousedown', function (e) {
      if (e.button !== 0 || !(e.ctrlKey || e.metaKey) || Planner.clickHandler) return;
      if (e.target.closest('.leaflet-marker-icon, .leaflet-control, .leaflet-popup')) return;
      start = map.mouseEventToContainerPoint(e); additive = e.shiftKey;   // Ctrl+Shift+drag adds to the selection
      e.stopPropagation();          // keep Leaflet's Shift box-zoom and map dragging out of it
      map.dragging.disable();
    }, true);
    window.addEventListener('mousemove', function (e) {
      if (!start) return;
      var p = map.mouseEventToContainerPoint(e);
      if (!rect && p.distanceTo(start) < 5) return;
      var b = L.latLngBounds(map.containerPointToLatLng(start), map.containerPointToLatLng(p));
      if (!rect) rect = L.rectangle(b, { color: '#1565c0', weight: 1, dashArray: '4 4', fillOpacity: 0.08, interactive: false }).addTo(map);
      else rect.setBounds(b);
    });
    window.addEventListener('mouseup', function () {
      if (!start) return;
      map.dragging.enable();
      if (rect) {
        var b = rect.getBounds(); map.removeLayer(rect); rect = null;
        if (!additive) pointSel.clear();
        pts.forEach(function (q, j) { if (b.contains(q)) pointSel.add(j); });
        suppressClick = true;              // the click that follows the drag must not add a point
        setTimeout(function () { suppressClick = false; }, 300);
        renderHandles();
        if (!pointSel.size) toast('No points inside that box.', 2500);
      }
      start = null;
    });
  })();

  // ======================================================================
  //  Right-click menu (instead of the browser's) and the measuring tool
  // ======================================================================
  var menuEl = document.createElement('div');
  menuEl.id = 'ctx-menu'; menuEl.hidden = true; document.body.appendChild(menuEl);
  L.DomEvent.disableClickPropagation(menuEl); L.DomEvent.disableScrollPropagation(menuEl);
  function hideMenu() { menuEl.hidden = true; if (menuRing) { map.removeLayer(menuRing); menuRing = null; } }
  /** items: { label, icon, action, disabled, hint } or 'sep'. */
  function showMenu(ev, header, items) {
    menuEl.innerHTML = '';
    if (header) { var h = document.createElement('div'); h.className = 'cm-head'; h.textContent = header; menuEl.appendChild(h); }
    items.forEach(function (it) {
      if (it === 'sep') { menuEl.appendChild(document.createElement('hr')); return; }
      var b = document.createElement('button');
      b.innerHTML = '<span class="cm-ic"></span><span class="cm-l"></span>' + (it.hint ? '<span class="cm-k"></span>' : '');
      b.querySelector('.cm-ic').textContent = it.icon || '';
      b.querySelector('.cm-l').textContent = it.label;
      if (it.hint) b.querySelector('.cm-k').textContent = it.hint;
      b.disabled = !!it.disabled;
      b.onclick = function () { hideMenu(); it.action(); };
      menuEl.appendChild(b);
    });
    menuEl.hidden = false;
    var x = ev.clientX, y = ev.clientY, w = menuEl.offsetWidth, hgt = menuEl.offsetHeight;
    menuEl.style.left = Math.max(4, Math.min(x, window.innerWidth - w - 4)) + 'px';
    menuEl.style.top = Math.max(4, Math.min(y, window.innerHeight - hgt - 4)) + 'px';
    return menuEl;
  }
  document.addEventListener('mousedown', function (e) { if (!menuEl.hidden && !menuEl.contains(e.target)) hideMenu(); }, true);
  map.on('movestart zoomstart', hideMenu);
  function copyText(t) {
    (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { toast('Copied: ' + t, 2500); },
      function () { prompt('Copy:', t); });
  }

  map.getContainer().addEventListener('contextmenu', function (e) { e.preventDefault(); });
  map.on('contextmenu', function (e) {
    if (Planner.clickHandler) return;
    var ev = e.originalEvent, ll0 = e.latlng;
    // close to a point of the line being edited: point menu (tolerant of a near miss)
    if (pts.length && !activeHidden()) {
      var best = -1, bd = 14;
      for (var j = 0; j < pts.length; j++) { var d = map.latLngToContainerPoint(pts[j]).distanceTo(e.containerPoint); if (d < bd) { bd = d; best = j; } }
      if (best >= 0) { pointMenu(best, ev); return; }
    }
    var lat = ll0.lat, lng = ll0.lng, dec = lat.toFixed(6) + ', ' + lng.toFixed(6), dmsTxt = dms(lat, 'N', 'S') + ' ' + dms(lng, 'E', 'W');
    var hidden = activeHidden(), items = [];
    if (measure.pts.length) {
      if (measure.active) items.push({ label: 'Finish measuring', icon: '✔', hint: 'Enter', action: finishMeasure });
      items.push({ label: 'Clear the measurement', icon: '✕', hint: 'Esc', action: clearMeasure });
      items.push('sep');
    }
    items.push({ label: 'Measure distance from here', icon: '📏', hint: 'M', action: function () { startMeasure(ll0); } });
    items.push('sep');
    items.push({ label: pts.length ? 'Route here (from the end of the line)' : 'Start the line here', icon: '🧭', disabled: hidden,
                 action: function () { var q = ll(ll0); if (!pts.length) { snapshot(); pts.push(q); changed(); } else routeTo(q); } });
    items.push({ label: 'Straight line here', icon: '✏️', disabled: hidden || !pts.length,
                 action: function () { snapshot(); pts.push(ll(ll0)); changed(); } });
    items.push({ label: 'Start a new line here', icon: '➕', action: function () {
      var l = makeLine('Route ' + (lines.length + 1), [ll(ll0)]); lines.push(l); activate(l.id); scheduleLinesSave(); } });
    items.push('sep');
    items.push({ label: 'Copy coordinates (' + lat.toFixed(5) + ', ' + lng.toFixed(5) + ')', icon: '📋', action: function () { copyText(dec); } });
    items.push({ label: 'Copy as ' + dmsTxt, icon: '📋', action: function () { copyText(dmsTxt); } });
    items.push({ label: 'Imagery dates here', icon: '📅', action: function () { imageryDates(ll0); } });
    items.push({ label: 'Zoom in here', icon: '🔍', action: function () { map.setView(ll0, Math.min(map.getMaxZoom(), map.getZoom() + 2)); } });
    Planner.menuItems.forEach(function (fn) { var more = fn(ll0); if (more && more.length) { items.push('sep'); items.push.apply(items, more); } });
    items.push('sep');
    items.push({ label: 'Open this spot in Google Maps', icon: '🌍', action: function () { window.open('https://www.google.com/maps/search/?api=1&query=' + lat.toFixed(6) + ',' + lng.toFixed(6), '_blank', 'noopener'); } });
    items.push({ label: 'Open this spot in OpenStreetMap', icon: '🗺️', action: function () { window.open('https://www.openstreetmap.org/?mlat=' + lat.toFixed(6) + '&mlon=' + lng.toFixed(6) + '#map=17/' + lat.toFixed(5) + '/' + lng.toFixed(5), '_blank', 'noopener'); } });
    var el = elevSync(lat, lng), head = dec + (isNaN(el) ? '' : ' · ' + Math.round(el) + ' m');
    var menu = showMenu(ev, head, items);
    if (isNaN(el)) loadDem([[lat, lng]]).then(function () {
      var e2 = elevSync(lat, lng), h = menu.querySelector('.cm-head');
      if (!isNaN(e2) && h && !menuEl.hidden) h.textContent = dec + ' · ' + Math.round(e2) + ' m';
    });
  });

  // ---- measuring: click along; nothing is added to your lines ----
  var measure = { active: false, pts: [], layer: L.layerGroup().addTo(map), rubber: null };
  var measureLine = L.polyline([], { color: '#111', weight: 2.5, dashArray: '6 5', interactive: false });
  var rubber = L.polyline([], { color: '#111', weight: 1.5, dashArray: '3 5', interactive: false });
  function startMeasure(at) {
    clearMeasure();
    measure.active = true;
    measureLine.addTo(measure.layer); rubber.addTo(measure.layer);
    map.doubleClickZoom.disable();
    $('map').classList.add('mode-measure');
    addMeasurePoint(at);
    toast('Measuring: click to add points. Double-click, Enter or right-click to finish; Esc to clear.', 5000);
  }
  function addMeasurePoint(at) {
    measure.pts.push(at);
    L.circleMarker(at, { radius: 3.5, color: '#111', weight: 2, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(measure.layer);
    measureLine.setLatLngs(measure.pts);
    updateMeasureBox();
  }
  function finishMeasure() {
    measure.active = false; rubber.setLatLngs([]);
    map.doubleClickZoom.enable();
    $('map').classList.remove('mode-measure');
    updateMeasureBox();
  }
  function clearMeasure() {
    if (measure.active) finishMeasure();
    measure.pts = []; measure.layer.clearLayers(); measureLine.setLatLngs([]); rubber.setLatLngs([]);
    $('measure-box').hidden = true;
    document.querySelector('.pp-head').classList.remove('measuring');
  }
  function pathLen(a) { var t = 0; for (var i = 1; i < a.length; i++) t += a[i - 1].distanceTo(a[i]); return t; }
  function bearing(a, b) {
    var f1 = a.lat * RAD, f2 = b.lat * RAD, dl = (b.lng - a.lng) * RAD;
    var y = Math.sin(dl) * Math.cos(f2), x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
    return (Math.atan2(y, x) / RAD + 360) % 360;
  }
  var measureToken = 0;
  function updateMeasureBox(cursor) {
    var mp = measure.pts, box = $('measure-box');
    document.querySelector('.pp-head').classList.toggle('measuring', !!mp.length);
    if (!mp.length) { box.hidden = true; return; }
    var all = cursor ? mp.concat([cursor]) : mp, total = pathLen(all);
    var last = all.length > 1 ? all[all.length - 2].distanceTo(all[all.length - 1]) : 0;
    var html = '<b>' + fmtKm(total) + '</b>';
    if (all.length > 2) html += ' &middot; last leg ' + fmtKm(last) + ' &middot; straight line ' + fmtKm(all[0].distanceTo(all[all.length - 1]));
    if (all.length > 1) {
      var brg = bearing(all[all.length - 2], all[all.length - 1]), lastP = all[all.length - 1];
      html += ' &middot; bearing ' + Math.round(brg) + '° true';
      if (window.WMM) {   // magnetic bearing for a compass (World Magnetic Model 2025)
        var dec = WMM.declination(lastP.lat, lastP.lng, 0, WMM.year());
        html += ' <span title="Magnetic declination here ' + Math.abs(dec).toFixed(1) + '° ' + (dec < 0 ? 'west' : 'east') + ' (WMM2025). Use this on a compass.">/ ' + Math.round(((brg - dec) % 360 + 360) % 360) + '° magnetic</span>';
      }
    }
    var e0 = elevSync(all[0].lat, all[0].lng), e1 = elevSync(all[all.length - 1].lat, all[all.length - 1].lng);
    if (all.length > 1 && !isNaN(e0) && !isNaN(e1)) html += ' &middot; height ' + (e1 >= e0 ? '+' : '') + Math.round(e1 - e0) + ' m';
    html += ' <span id="measure-climb"></span>';
    html += measure.active ? ' <button id="m-finish">Finish</button>' : '';
    html += ' <button id="m-clear">Clear</button>';
    box.innerHTML = html; box.hidden = false;
    if ($('m-finish')) $('m-finish').onclick = finishMeasure;
    $('m-clear').onclick = clearMeasure;
    // ascent / descent along the measured line (not for the moving cursor leg, to keep it light)
    if (!cursor && mp.length > 1) {
      var tok = ++measureToken, r = resample(mp.map(ll));
      loadDem(r.p).then(function () {
        if (tok !== measureToken) return;
        var e = r.p.map(function (q) { return elevSync(q[0], q[1]); });
        if (e.some(isNaN)) return;
        var c = climb(e, 0, e.length - 1), el = $('measure-climb');
        if (el) el.innerHTML = '&middot; ↑' + Math.round(c.up) + ' m ↓' + Math.round(c.down) + ' m';
      });
    }
  }
  map.on('mousemove', function (e) {
    lastMouse = e.latlng;
    if (!measure.active || !measure.pts.length) return;
    rubber.setLatLngs([measure.pts[measure.pts.length - 1], e.latlng]);
    updateMeasureBox(e.latlng);
  });
  map.on('dblclick', function () {
    if (!measure.active) return;
    // the two clicks of a double-click each added a point: drop the duplicates at the end
    var mp = measure.pts;
    while (mp.length > 1 && map.latLngToContainerPoint(mp[mp.length - 1]).distanceTo(map.latLngToContainerPoint(mp[mp.length - 2])) < 6) mp.pop();
    measure.layer.clearLayers(); measureLine.addTo(measure.layer); rubber.addTo(measure.layer);
    mp.forEach(function (q) { L.circleMarker(q, { radius: 3.5, color: '#111', weight: 2, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(measure.layer); });
    measureLine.setLatLngs(mp);
    finishMeasure();
  });
  var lastMouse = null;

  // ---- clicking the line (in any mode) inserts a point there ----
  function nearestOnTrack(latlng) {
    var p = map.latLngToLayerPoint(latlng), best = { d: Infinity, i: -1, pt: null };
    for (var i = 0; i < pts.length - 1; i++) {
      var a = map.latLngToLayerPoint(pts[i]), b = map.latLngToLayerPoint(pts[i + 1]);
      var q = L.LineUtil.closestPointOnSegment(p, a, b), d = q.distanceTo(p);
      if (d < best.d) best = { d: d, i: i, pt: q };
    }
    return best;
  }
  line.on('click', function (e) {
    L.DomEvent.stop(e);
    if (measure.active) { addMeasurePoint(e.latlng); return; }
    var n = nearestOnTrack(e.latlng); if (n.i < 0) return;
    snapshot(); pts.splice(n.i + 1, 0, llk(map.layerPointToLatLng(n.pt), pts[n.i])); changed();
  });

  // ---- modes ----
  function setMode(m) {
    mode = m; saved.mode = m; persist();
    document.querySelectorAll('.modes button').forEach(function (b) { b.classList.toggle('active', b.dataset.mode === m); });
    var el = $('map'); el.classList.remove('mode-off', 'mode-straight', 'mode-route'); el.classList.add('mode-' + m);
    renderHandles();
  }
  document.querySelectorAll('.modes button').forEach(function (b) { b.onclick = function () { setMode(b.dataset.mode); }; });
  function setHint(extra) {
    if (activeHidden()) { $('hint').textContent = 'The line you are editing is hidden: tick it in the Lines list to see and edit it.'; return; }
    var h = !pts.length
      ? (mode === 'off' ? 'Choose Route or Straight, then click the map to set the start.' : 'Click the map to set the start.')
      : (mode === 'route' ? 'Click to route on to the next spot (Shift+click: straight). ' :
         mode === 'straight' ? 'Click to add a straight section (Shift+click: routed). ' : '') +
        'Drag any point to move it, drag the small dots to add a bend, or click the line to add a point. Right-click anywhere for tools (measure, copy coordinates, imagery dates...); right-click or click a point for point options. Ctrl+drag a box to select several points (Ctrl+Shift+drag adds to the selection), then drag one to move them all or press Delete. Shift+drag zooms to a box.';
    $('hint').textContent = h + (extra ? ' ' + extra : '');
  }

  // ---- routing ----
  var routing = false;
  // Optional: allow paths tagged access=private (e.g. club huts) by uploading a relaxed copy of the profile.
  var customProfiles = {};
  function profileId(force) {
    var base = $('profile').value, priv = $('allow-private').checked;
    var hiking = base === 'hiking-mountain', sac = hiking ? +$('sac-max').value : 3;
    var climb = hiking && $('climb-on').checked ? { up: Math.max(0, +$('climb-up').value || 0), down: Math.max(0, +$('climb-down').value || 0), cut: Math.max(0, +$('climb-cut').value || 0) } : null;
    if (!priv && sac === 3 && !climb) return Promise.resolve(base);
    var key = base + '|' + priv + '|' + sac + '|' + (climb ? climb.up + '/' + climb.down + '/' + climb.cut : '');
    if (customProfiles[key] && !force) return customProfiles[key];
    // planner/profiles/<name>.brf are BRouter's standard profiles (-private: with the access=private rule relaxed);
    // the hiking profile's difficulty limit is changed here before it is uploaded
    customProfiles[key] = fetch('planner/profiles/' + base + (priv ? '-private' : '') + '.brf').then(function (r) {
      if (!r.ok) throw new Error('profile ' + base + ' not found');
      return r.text();
    }).then(function (brf) {
      if (climb) {
        // elevation is off in the standard hiking profile; switch it on with these weights:
        // each metre of climb (beyond the cut-off gradient) costs as much as 'up' metres of walking
        brf = brf.replace(/assign\s+consider_elevation\s*=?\s*(true|false)/, 'assign   consider_elevation     = true')
                 .replace(/assign\s+uphillcostvalue\s+[\d.]+/, 'assign   uphillcostvalue      ' + climb.up)
                 .replace(/assign\s+downhillcostvalue\s+[\d.]+/, 'assign   downhillcostvalue    ' + climb.down)
                 .replace(/assign\s+uphillcutoffvalue\s+[\d.]+/, 'assign   uphillcutoffvalue      ' + climb.cut)
                 .replace(/assign\s+downhillcutoffvalue\s+[\d.]+/, 'assign   downhillcutoffvalue  ' + climb.cut);
      }
      if (sac !== 3) {
        brf = brf.replace(/assign\s+SAC_scale_limit\s+\d+/, 'assign   SAC_scale_limit          ' + sac)
                 .replace(/assign\s+SAC_scale_preferred\s+\d+/, 'assign   SAC_scale_preferred      ' + Math.max(1, sac - 2));
      }
      return fetch('https://brouter.de/brouter/profile', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: brf });
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (!j.profileid) throw new Error(j.error || 'profile upload failed');
      return j.profileid;
    });
    customProfiles[key].catch(function () { delete customProfiles[key]; });
    return customProfiles[key];
  }
  function brouterOnce(a, b, prof) {
    var url = 'https://brouter.de/brouter?lonlats=' + a[1].toFixed(6) + ',' + a[0].toFixed(6) + '|' + b[1].toFixed(6) + ',' + b[0].toFixed(6) +
      '&profile=' + encodeURIComponent(prof) + '&alternativeidx=0&format=geojson';
    return fetch(url).then(function (r) {
      if (!r.ok) return r.text().then(function (t) { var e = new Error(t.trim().split('\n')[0].slice(0, 160) || ('HTTP ' + r.status)); e.status = r.status; throw e; });
      return r.json();
    });
  }
  /** Route from a to b. Resolves to the points to append (after a), with .warning set if the router could not reach b. */
  function brouter(a, b) {
    // "River / stream course": follow the waterways in OpenStreetMap (river.js) instead of BRouter
    if ($('profile').value === 'river' && Planner.riverRoute) return Planner.riverRoute(a, b);
    return profileId().then(function (prof) {
      return brouterOnce(a, b, prof).catch(function (err) {
        // uploaded profiles expire on the server: upload again once
        if (prof.indexOf('custom_') === 0 && /profile|not found|custom/i.test(err.message)) return profileId(true).then(function (p2) { return brouterOnce(a, b, p2); });
        throw err;
      });
    }).then(function (j) {
      var c = j.features[0].geometry.coordinates.map(function (q) { return [q[1], q[0]]; });
      var routedLen = +j.features[0].properties['track-length'] || 0;
      var gapEnd = dist(b, c[c.length - 1]), gapStart = dist(a, c[0]), direct = dist(a, b);
      var warning = null;
      if (routedLen < 5 && direct > 30) {
        // the router snapped both ends to the same spot: no usable path between them
        warning = 'No connected path found between these points' + ($('allow-private').checked ? '' : ' (it may be a private path; try "Allow private paths")') + '. Drew a straight line instead.';
        c = [b];
      } else {
        if (gapStart < 3) c.shift();
        if (gapEnd > 15) c.push(b);
        if (gapEnd > 60 || gapStart > 60)
          warning = 'The nearest routable path is ' + Math.round(Math.max(gapEnd, gapStart)) + ' m from where you clicked, so a straight section was added' +
            ($('allow-private').checked ? '.' : '. If that is a private path, tick "Allow private paths".');
      }
      c.warning = warning;
      return c;
    });
  }
  function routeTo(target) {
    if (routing) return;
    var from = pts[pts.length - 1];
    routing = true; pendingLine.setLatLngs([from, target]);
    brouter(from, target).then(function (c) {
      if (c.warning) toast(c.warning, 8000);
      snapshot(); pts = pts.concat(c); changed();
    }).catch(function (err) {
      toast('No route found (' + err.message + '). Drew a straight line instead.', 6000);
      snapshot(); pts.push(target); changed();
    }).then(function () { routing = false; pendingLine.setLatLngs([]); });
  }

  // ---- map clicks ----
  var Planner = window.Planner = { map: map, toast: toast, parseCoord: parseCoord, layerControl: layerControl, clickHandler: null, dms: dms,
    // ---- extension points for the feature modules (search.js, osm.js, terrain.js, ...) ----
    menuItems: [],        // functions (latlng) -> right-click menu items for an empty spot of the map
    pointMenuItems: [],   // functions ([lat,lng], index) -> menu items for a point of the line being edited
    chartLayers: [],      // functions (ctx) -> SVG drawn on the elevation profile, under the selection
    _ev: {},
    on: function (name, fn) { (this._ev[name] = this._ev[name] || []).push(fn); },
    emit: function (name, a) { (this._ev[name] || []).forEach(function (fn) { try { fn(a); } catch (err) { console.error(err); } }); } };
  map.on('click', function (e) {
    if (suppressClick) { suppressClick = false; return; }
    if (Planner.clickHandler) { Planner.clickHandler(e); return; }
    if (measure.active) { addMeasurePoint(e.latlng); return; }
    if (datesMode) { imageryDates(e.latlng); return; }
    if (mode === 'off') return;
    if (activeHidden()) { toast('The line you are editing is hidden. Tick it in the Lines list first.', 4000); return; }
    var p = ll(e.latlng), useRoute = (mode === 'route') !== !!(e.originalEvent && e.originalEvent.shiftKey);
    if (!pts.length || !useRoute) { snapshot(); pts.push(p); changed(); }
    else routeTo(p);
  });

  // ---- buttons ----
  $('undo').onclick = undo;
  $('redo').onclick = redo;
  $('reverse').onclick = function () {
    snapshot();
    var n = pts.length, k = pts.map(function (q) { return q[2]; });      // terrain marks belong to stretches: move them along
    pts = pts.slice().reverse().map(function (q, j) { return withTerrain(q, j < n - 1 ? k[n - 2 - j] : ''); });
    changed();
  };
  $('clear').onclick = function () {
    if (!pts.length || !confirm('Clear the whole plan? (You can undo.)')) return;
    snapshot(); pts = []; changed();
  };
  document.addEventListener('keydown', function (e) {
    if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    else if (e.ctrlKey || e.metaKey || e.altKey) return;
    else if (e.key === 'o' || e.key === 'O') setMode('off');
    else if (e.key === 's' || e.key === 'S') setMode('straight');
    else if (e.key === 'r' || e.key === 'R') setMode('route');
    else if (e.key === 'Escape') {
      if (!menuEl.hidden) { hideMenu(); return; }
      if (measure.pts.length) { clearMeasure(); return; }
      map.closePopup(); setDatesMode(false); clearPointSel();
    }
    else if (e.key === 'Enter' && measure.active) finishMeasure();
    else if ((e.key === 'm' || e.key === 'M') && lastMouse) startMeasure(lastMouse);
    else if ((e.key === 'Delete' || e.key === 'Backspace') && pointSel.size) { e.preventDefault(); deleteSelected(); }
    else if (pointSel.size && /^Arrow/.test(e.key)) {
      e.preventDefault();
      var st = e.shiftKey ? 10 : 1;
      nudgeSelection(e.key === 'ArrowLeft' ? -st : e.key === 'ArrowRight' ? st : 0, e.key === 'ArrowUp' ? -st : e.key === 'ArrowDown' ? st : 0);
    }
  });

  // ======================================================================
  //  Profile and statistics
  // ======================================================================
  var STEP = 10;            // resample spacing (m)
  var prof = null;          // { d:[], e:[], p:[[lat,lng]], vi:[] (track vertex index before the sample) }
  var profToken = 0;

  function resample(track) {
    var d = [], p = [], vi = [], k = [], total = 0;
    if (track.length < 2) return { d: d, p: p, vi: vi, k: k };
    d.push(0); p.push(track[0]); vi.push(0); k.push(track[0][2] || '');
    var carry = 0;
    for (var i = 0; i < track.length - 1; i++) {
      var a = track[i], b = track[i + 1], L0 = dist(a, b);
      var s = STEP - carry;
      while (s < L0) {
        var f = s / L0;
        d.push(total + s); p.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]); vi.push(i); k.push(a[2] || '');
        s += STEP;
      }
      carry = L0 - (s - STEP);
      total += L0;
      if (i === track.length - 2 || carry > STEP / 2) { d.push(total); p.push(b); vi.push(i); k.push(a[2] || ''); carry = 0; }
    }
    return { d: d, p: p, vi: vi, k: k };
  }

  function computeProfile() {
    var token = ++profToken;
    clearSelection(true);
    if (pts.length < 2) { prof = null; renderStats(); drawChart(); Planner.emit('profile', null); return; }
    var r = resample(pts);
    loadDem(r.p).then(function () {
      if (token !== profToken) return;
      r.e0 = r.p.map(function (q) { return elevSync(q[0], q[1]); });
      // fill any gaps (missing tiles) by carrying neighbours
      for (var i = 0; i < r.e0.length; i++) if (isNaN(r.e0[i])) r.e0[i] = i ? r.e0[i - 1] : 0;
      r.e = r.e0.slice();
      r.source = 'SRTM 30 m';
      prof = r; renderStats(); drawChart();
      Planner.emit('profile', prof);
      refineLidar(token, r);
    });
  }

  // ---------------- City of Cape Town 2025 LiDAR (2 m bare-earth DTM) ----------------
  // Queried point by point (WMS GetFeatureInfo, ~2 answers/s), so it refines the SRTM profile in the
  // background: heights every ~40 m along the line, and the SRTM shape is corrected in between.
  var LIDAR_KEY = 'planner.lidar', LIDAR_SPACING = 40, LIDAR_PARALLEL = 6;
  var lidarCache = {};
  try { lidarCache = JSON.parse(localStorage.getItem(LIDAR_KEY)) || {}; } catch (e) { lidarCache = {}; }
  var lidarSaveTimer;
  function saveLidarCache() {
    clearTimeout(lidarSaveTimer);
    lidarSaveTimer = setTimeout(function () {
      var keys = Object.keys(lidarCache);
      if (keys.length > 40000) keys.slice(0, keys.length - 40000).forEach(function (k) { delete lidarCache[k]; });
      try { localStorage.setItem(LIDAR_KEY, JSON.stringify(lidarCache)); } catch (e) { /* full */ }
    }, 1000);
  }
  function lidarKey(p) { return p[0].toFixed(5) + ',' + p[1].toFixed(5); }
  function lidarQuery(p) {
    var x = p[1] * 20037508.342789244 / 180, y = Math.log(Math.tan((90 + p[0]) * Math.PI / 360)) * 6378137, d = 3;
    var url = COCT_URL + '?service=WMS&version=1.3.0&request=GetFeatureInfo&layers=Elevation_DTM_2m&query_layers=Elevation_DTM_2m' +
      '&styles=&crs=EPSG:3857&bbox=' + [x - d, y - d, x + d, y + d].join(',') + '&width=3&height=3&i=1&j=1&info_format=application/json&format=image/png';
    return fetch(url).then(function (r) { return r.json(); }).then(function (j) {
      var b = j.layers && j.layers[0] && j.layers[0].raw && j.layers[0].raw.bands;
      var v = b && b[0] ? +b[0].value : NaN, alpha = b && b[1] ? +b[1].value : 255;
      return (isNaN(v) || alpha === 0 || v < -100 || v > 3500) ? null : v;   // null = no LiDAR here
    });
  }
  /** Points to query: every vertex at least 15 m from the previous one, and every 40 m along longer segments. */
  function lidarPoints(track) {
    var out = [], cum = 0, lastD = -1e9;
    for (var i = 0; i < track.length; i++) {
      if (i > 0) {
        var a = track[i - 1], b = track[i], L0 = dist(a, b);
        for (var s = LIDAR_SPACING; s < L0 - 10; s += LIDAR_SPACING) {
          var f = s / L0; out.push({ d: cum + s, p: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f] }); lastD = cum + s;
        }
        cum += L0;
      }
      if (i === 0 || i === track.length - 1 || cum - lastD >= 15) { out.push({ d: cum, p: track[i] }); lastD = cum; }
    }
    return out.filter(function (q) { return COCT_BOUNDS.contains(q.p); });
  }
  function applyLidar(r, qs) {
    // corrections (LiDAR minus SRTM) known along the line, interpolated onto the 10 m samples
    var known = [];
    qs.forEach(function (q) {
      var v = lidarCache[lidarKey(q.p)];
      if (typeof v === 'number') known.push({ d: q.d, delta: v - elevSync(q.p[0], q.p[1]) });
    });
    known.sort(function (a, b) { return a.d - b.d; });
    var k = 0, used = 0;
    for (var i = 0; i < r.d.length; i++) {
      var d = r.d[i];
      while (k < known.length - 1 && known[k + 1].d <= d) k++;
      var A = known[k], B = known[k + 1], delta;
      if (A && A.d <= d && B && B.d - A.d <= 2.5 * LIDAR_SPACING) delta = A.delta + (B.delta - A.delta) * (d - A.d) / ((B.d - A.d) || 1);
      else if (A && Math.abs(d - A.d) <= LIDAR_SPACING) delta = A.delta;
      else if (B && Math.abs(B.d - d) <= LIDAR_SPACING) delta = B.delta;
      if (delta === undefined || isNaN(delta)) { r.e[i] = r.e0[i]; continue; }
      r.e[i] = r.e0[i] + delta; used++;
    }
    r.lidarShare = used / r.d.length;
    r.source = r.lidarShare > 0.98 ? 'Cape Town LiDAR 2025 (2 m)' : r.lidarShare > 0 ? 'LiDAR 2025 (' + Math.round(r.lidarShare * 100) + '% of route) + SRTM' : 'SRTM 30 m';
  }
  function refineLidar(token, r) {
    if (!$('use-lidar').checked) return;
    var qs = lidarPoints(pts);
    if (!qs.length) return;
    var todo = qs.filter(function (q) { return !(lidarKey(q.p) in lidarCache); });
    var done = qs.length - todo.length, total = qs.length, next = 0, active = 0, dirty = false;
    function redraw(final) {
      if (token !== profToken) return;
      applyLidar(r, qs);
      r.progress = final ? '' : 'LiDAR ' + done + '/' + total + '…';
      renderStats(); drawChart();
      if (final) Planner.emit('profile', prof);
    }
    if (!todo.length) { redraw(true); return; }
    redraw(false);
    var tick = setInterval(function () { if (dirty) { dirty = false; redraw(false); } }, 1500);
    function pump() {
      if (token !== profToken) { clearInterval(tick); return; }           // track changed: stop
      while (active < LIDAR_PARALLEL && next < todo.length) {
        var q = todo[next++]; active++;
        (function (q) {
          lidarQuery(q.p).then(function (v) { lidarCache[lidarKey(q.p)] = v; }, function () { /* not cached; retried next time */ })
            .then(function () {
              active--; done++; dirty = true; saveLidarCache();
              if (next >= todo.length && !active) { clearInterval(tick); redraw(true); } else pump();
            });
        })(q);
      }
    }
    pump();
  }
  $('use-lidar').checked = saved.lidar !== false;
  $('use-lidar').onchange = function () { saved.lidar = this.checked; persist(); computeProfile(); };

  /** Ascent/descent with a small hysteresis so DEM noise is not counted as climbing. */
  var HYST = 3;
  function climb(e, i0, i1) {
    var up = 0, down = 0, ref = e[i0];
    for (var i = i0 + 1; i <= i1; i++) {
      var v = e[i];
      if (v - ref >= HYST) { up += v - ref; ref = v; }
      else if (ref - v >= HYST) { down += ref - v; ref = v; }
    }
    return { up: up, down: down };
  }
  /** Naismith's rule: 5 km/h plus 1 hour per 600 m of ascent. */
  // ---- walking-time estimate (settings: method, flat speed, climb rate, pace factor, rests) ----
  var timeCfg = Object.assign({ method: 'naismith', flat: 5, climb: 600, desc: 0, factor: 1, rest: 0, stops: 0, rough: 1.5, bundu: 2.5, up: 300, down: 500 }, saved.timeCfg || {});
  /** Hours to walk samples i0..i1 of the profile. */
  var STEEP_DOWN = 0.15;    // descents steeper than 15 % get the extra descent time (gentle ones are walked at about flat speed)
  /** Hours for one short stretch (dd metres along, dh metres up or down), before the pace factor and rests. */
  function binHours(dd, dh, cfg) {
    if (cfg.method === 'din') {
      var th = dd / 1000 / cfg.flat, tv = dh > 0 ? dh / cfg.up : -dh / cfg.down;
      return Math.max(th, tv) + Math.min(th, tv) / 2;
    }
    if (cfg.method === 'tobler') {
      var k = cfg.flat / (6 * Math.exp(-3.5 * 0.05)), sl = dd ? dh / dd : 0;
      return dd / 1000 / (k * 6 * Math.exp(-3.5 * Math.abs(sl + 0.05)));
    }
    var h = dd / 1000 / cfg.flat + Math.max(0, dh) / cfg.climb;
    if (dh < 0 && dd && -dh / dd > STEEP_DOWN) h += -dh / 100 * (cfg.desc || 0) / 60;
    return h;
  }
  function walkTime(i0, i1, P, cfg) {
    P = P || prof; cfg = cfg || timeCfg;
    var d = P.d, e = P.e, h = 0, BIN = 50;
    // work in ~50 m steps so gradients are not just DEM noise
    var idx = [i0];
    for (var i = i0 + 1; i <= i1; i++) if (d[i] - d[idx[idx.length - 1]] >= BIN || i === i1) idx.push(i);
    if (cfg.method === 'din' || cfg.method === 'tobler') {
      for (var j = 1; j < idx.length; j++) h += binHours(d[idx[j]] - d[idx[j - 1]], e[idx[j]] - e[idx[j - 1]], cfg);
    } else {
      // Naismith: flat time + climb time (total ascent, with the usual small-bump filter) + extra time on steep descents
      h = (d[i1] - d[i0]) / 1000 / cfg.flat + climb(e, i0, i1).up / cfg.climb;
      for (var q = 1; q < idx.length; q++) {
        var ddq = d[idx[q]] - d[idx[q - 1]], dhq = e[idx[q]] - e[idx[q - 1]];
        if (dhq >= 0 || !ddq) continue;
        if (cfg.desc && -dhq / ddq > STEEP_DOWN) h += -dhq / 100 * cfg.desc / 60;
        if (cfg.method === 'langmuir') {
          // Langmuir: descents of 5-12 degrees save 10 min per 300 m, steeper than 12 degrees cost 10 min per 300 m
          // (the saving never makes a stretch faster than 1.5 x the flat speed)
          var deg = Math.atan(-dhq / ddq) * 180 / Math.PI;
          if (deg >= 5 && deg <= 12) h -= Math.min((-dhq) / 300 * (10 / 60), ddq / 1000 / cfg.flat / 3);
          else if (deg > 12) h += (-dhq) / 300 * (10 / 60);
        }
      }
    }
    // marked stretches (rough ground, bundu bashing) take their factor times as long
    if (P.k) for (var t = 1; t < idx.length; t++) {
      var kf = terrainFactor(P.k[idx[t]], cfg);
      if (kf !== 1) h += (kf - 1) * binHours(d[idx[t]] - d[idx[t - 1]], e[idx[t]] - e[idx[t - 1]], cfg);
    }
    h *= cfg.factor;
    return h * (1 + cfg.rest / 60);          // short rests: minutes added per hour of walking
  }
  /** Long stops (lunch, waiting for the group): a fixed number of minutes for the whole day, in hours. */
  function longStops(cfg) { return ((cfg || timeCfg).stops || 0) / 60; }
  // ---- calibration from recorded tracks (GPX with timestamps) ----
  /** Split a recorded line into ~200 m pieces with distance, climb (DEM), steep descent, moving time, short stops and terrain mark;
      long stops (10 min or more: lunch, waiting) are counted apart. */
  var LONG_STOP = 600;
  function recordedPieces(l) {
    var t = l.times.map(function (x) { return new Date(x).getTime(); }), P = l.pts, n = P.length;
    return loadDem(P).then(function () {
      var e = P.map(function (q) { return elevSync(q[0], q[1]); });
      for (var i = 0; i < n; i++) if (isNaN(e[i])) e[i] = i ? e[i - 1] : 0;
      // light smoothing: GPS points can be a few metres apart, the DEM is ~30 m
      var es = e.map(function (_, i) { var a = Math.max(0, i - 2), b = Math.min(n - 1, i + 2), s2 = 0; for (var k = a; k <= b; k++) s2 += e[k]; return s2 / (b - a + 1); });
      // stops: stretches where you stay within ~25 m of one spot, at the same height, for at least 2 minutes
      // (slow climbing or scrambling is not a stop); 1 = short stop, 2 = long stop
      var stopAt = new Uint8Array(n);       // interval i-1 -> i lies inside a stop
      for (var a = 0; a < n - 1; ) {
        var b = a;
        while (b + 1 < n && dist(P[a], P[b + 1]) <= 25 && Math.abs(es[b + 1] - es[a]) <= 8) b++;    // same spot and same height
        var dur = (t[b] - t[a]) / 1000;
        if (b > a && dur >= 120) { for (var q = a + 1; q <= b; q++) stopAt[q] = dur >= LONG_STOP ? 2 : 1; a = b; } else a++;
      }
      var pieces = [], cur = null, cum = 0, total = { dist: 0, up: 0, moving: 0, stopped: 0, longStop: 0, span: (t[n - 1] - t[0]) / 3600000 };
      for (i = 1; i < n; i++) {
        var dd = dist(P[i - 1], P[i]), dt = (t[i] - t[i - 1]) / 1000;
        if (!(dt >= 0) || !isFinite(dt)) continue;
        if (!cur) cur = { dist: 0, moving: 0, stopped: 0, i0: i - 1, km0: cum, kd: {} };
        cur.dist += dd; cum += dd;
        var kk = P[i - 1][2] || ''; cur.kd[kk] = (cur.kd[kk] || 0) + dd;
        if (stopAt[i] === 2) total.longStop += dt / 3600;
        else if (stopAt[i] === 1) cur.stopped += dt / 3600;
        else cur.moving += dt / 3600;
        if (cur.dist >= 200 || i === n - 1) {
          var c = climb(es, cur.i0, i);
          cur.up = c.up; cur.down = c.down;
          // descent on steep ground (steeper than 15 %), in ~50 m steps
          var sd = 0, j0 = cur.i0, acc = 0;
          for (var j = cur.i0 + 1; j <= i; j++) {
            acc += dist(P[j - 1], P[j]);
            if (acc >= 50 || j === i) { var dh = es[j] - es[j0]; if (dh < 0 && acc && -dh / acc > STEEP_DOWN) sd -= dh; j0 = j; acc = 0; }
          }
          cur.steepDown = sd; cur.end = cum; cur.took = cur.moving + cur.stopped;   // short stops (breathers, regrouping) count as walking
          cur.kind = Object.keys(cur.kd).reduce(function (best, k) { return cur.kd[k] > (cur.kd[best] || 0) ? k : best; }, '');
          pieces.push(cur);
          total.dist += cur.dist; total.up += cur.up; total.moving += cur.moving; total.stopped += cur.stopped;
          cur = null;
        }
      }
      return { pieces: pieces, total: total };
    });
  }
  /** Least squares: hours (moving + short stops) = km * a + metres up * b (+ metres of steep descent * c). */
  function lsqPace(keep, withDesc) {
    var m = withDesc ? 3 : 2, A = [], B = [], i, j, k;
    for (i = 0; i < m; i++) { A.push([0, 0, 0].slice(0, m)); B.push(0); }
    keep.forEach(function (p) {
      var x = [p.dist / 1000, p.up, p.steepDown];
      for (i = 0; i < m; i++) { B[i] += x[i] * p.took; for (j = 0; j < m; j++) A[i][j] += x[i] * x[j]; }
    });
    for (i = 0; i < m; i++) {          // Gaussian elimination with pivoting
      var piv = i; for (k = i + 1; k < m; k++) if (Math.abs(A[k][i]) > Math.abs(A[piv][i])) piv = k;
      var tA = A[i]; A[i] = A[piv]; A[piv] = tA; var tB = B[i]; B[i] = B[piv]; B[piv] = tB;
      if (Math.abs(A[i][i]) < 1e-12) return null;
      for (k = i + 1; k < m; k++) { var f = A[k][i] / A[i][i]; for (j = i; j < m; j++) A[k][j] -= f * A[i][j]; B[k] -= f * B[i]; }
    }
    var x = new Array(m);
    for (i = m - 1; i >= 0; i--) { var sum = B[i]; for (j = i + 1; j < m; j++) sum -= A[i][j] * x[j]; x[i] = sum / A[i][i]; }
    return { a: x[0], b: x[1], c: m === 3 ? x[2] : 0 };
  }
  /** Fit flat speed, climb time and steep-descent time to the time of normal (unmarked) pieces, robustly.
      Short stops are part of that time: with a heavy pack or a group, catching your breath and regrouping are part of
      how long a climb takes. Long stops (lunch) are counted apart. */
  function fitPace(pieces) {
    var keep = pieces.filter(function (p) { return p.took > 0 && p.dist > 50 && !p.kind; });
    var res = null;
    for (var pass = 0; pass < 3; pass++) {
      if (keep.length < 4) return res;
      var sdTot = keep.reduce(function (s2, p) { return s2 + p.steepDown; }, 0);
      var r = sdTot > 80 ? lsqPace(keep, true) : null;        // only fit the descent time when there was real steep descent
      if (!r || r.c < 0) r = lsqPace(keep, false);
      if (!r || r.a <= 0) return res;
      if (r.b <= 0) r.b = 1 / 2000;    // hardly any climbing in the data
      var descMin = r.c * 100 * 60;
      res = { flat: 1 / r.a, climb: 1 / r.b, desc: descMin, descFitted: sdTot > 80,
              plausible: 1 / r.a > 1.5 && 1 / r.a < 8 && 1 / r.b > 150 && 1 / r.b < 12000 && descMin < 40 };
      // drop pieces that are far off (GPS glitches, scrambles, photo stops that were not caught)
      var errs = keep.map(function (p) { return Math.abs(p.took - (p.dist / 1000 * r.a + p.up * r.b + p.steepDown * r.c)); });
      var med = errs.slice().sort(function (x, y) { return x - y; })[errs.length >> 1] || 0;
      keep = keep.filter(function (_, i) { return errs[i] <= Math.max(4 * med, 1 / 60); });
    }
    return res;
  }
  /** Model hours for a recorded piece (before rests), with settings cfg. */
  function pieceHours(p, cfg) {
    var h;
    if (cfg.method === 'din') { var th = p.dist / 1000 / cfg.flat, tv = p.up / cfg.up + p.down / cfg.down; h = Math.max(th, tv) + Math.min(th, tv) / 2; }
    else if (cfg.method === 'tobler') h = binHours(p.dist, p.up - p.down, cfg);
    else h = p.dist / 1000 / cfg.flat + p.up / cfg.climb + p.steepDown / 100 * (cfg.desc || 0) / 60;
    return h * (cfg.factor || 1);
  }
  function round(v, step) { return Math.round(v / step) * step; }
  function calibrate(list) {
    var recs = list.filter(function (l) { var cur = l.id === activeId ? pts : l.pts; return l.times && l.times.length === cur.length && cur.length > 10; });
    if (!recs.length) { toast('No recorded track with timestamps (import a GPX recorded on a GPS or phone).', 6000); return; }
    toast('Comparing ' + recs.length + ' recorded track' + (recs.length > 1 ? 's' : '') + '…', 3000);
    Promise.all(recs.map(function (l) {
      return recordedPieces({ pts: l.id === activeId ? pts : l.pts, times: l.times }).then(function (r) { r.line = l; return r; });
    })).then(function (rs) {
      var T = { dist: 0, up: 0, moving: 0, stopped: 0, longStop: 0, span: 0 };
      rs.forEach(function (r) { Object.keys(T).forEach(function (k) { T[k] += r.total[k]; }); });
      // the current settings' estimate (without rests) for the same tracks
      var est = 0, noRest = Object.assign({}, timeCfg);
      rs.forEach(function (r) {
        var pr = resample(r.line.id === activeId ? pts : r.line.pts);
        pr.e = pr.p.map(function (q) { var v = elevSync(q[0], q[1]); return isNaN(v) ? 0 : v; });
        est += walkTime(0, pr.d.length - 1, pr, noRest) + longStops();
      });
      showCalibration(rs, T, est);
    });
  }
  function showCalibration(rs, T, est) {
    var box = $('calib'), name = rs.length === 1 ? '“' + rs[0].line.name + '”' : rs.length + ' recorded tracks';
    var all = [].concat.apply([], rs.map(function (r) { r.pieces.forEach(function (p) { p.track = r.line.name; }); return r.pieces; }));
    var normal = function (p) { return !p.kind && !p.slow; };
    var fit, restPerH, ref, slow = [];
    // two rounds: fit, find stretches far slower than the fit (unmarked bush, scrambles), leave them out, fit again
    for (var round2 = 0; round2 < 2; round2++) {
      fit = fitPace(all.filter(normal));
      if (fit && !fit.plausible) fit = null;      // e.g. a sparse or odd recording: offer only the overall correction
      var mv = 0, st = 0;
      all.forEach(function (p) { if (normal(p)) { mv += p.moving; st += p.stopped; } });
      restPerH = mv ? st / mv * 60 : 0;       // shown for information: short stops are already inside the fitted times
      ref = fit ? { method: 'naismith', flat: fit.flat, climb: fit.climb, desc: Math.max(0, fit.desc), factor: 1 } : Object.assign({}, timeCfg);
      if (round2) break;
      // slow stretches: at least 2x the time the fitted pace (with short rests) gives, over 300 m or more
      slow = [];
      rs.forEach(function (r) {
        var run = null;
        r.pieces.forEach(function (p, i) {
          var model = pieceHours(p, ref), took = p.took;
          var isSlow = !p.kind && model > 0 && took > 2 * model;
          if (isSlow) { if (!run) run = { track: r.line.name, km0: p.km0, ps: [] }; run.ps.push(p); run.end = p.end; run.gap = 0; }
          else if (run && !p.kind && run.gap === 0 && r.pieces[i + 1] && !r.pieces[i + 1].kind &&
                   r.pieces[i + 1].took > 2 * pieceHours(r.pieces[i + 1], ref)) { run.ps.push(p); run.gap = 1; }
          else { if (run && run.end - run.km0 >= 300) slow.push(run); run = null; }
        });
        if (run && run.end - run.km0 >= 300) slow.push(run);
      });
      slow.forEach(function (sl) { sl.ps.forEach(function (p) { p.slow = true; }); });
      if (!slow.length) break;
    }
    var restOf = function (h) { return fit ? h : h * (1 + timeCfg.rest / 60); };
    slow.forEach(function (sl) {
      sl.took = sl.ps.reduce(function (s2, p) { return s2 + p.took; }, 0);
      sl.factor = sl.took / restOf(sl.ps.reduce(function (s2, p) { return s2 + pieceHours(p, ref); }, 0));
    });
    // marked terrain: how many times your normal time it took
    var terr = {};
    all.forEach(function (p) {
      if (!p.kind) return;
      var o = terr[p.kind] = terr[p.kind] || { dist: 0, took: 0, model: 0 };
      o.dist += p.dist; o.took += p.took; o.model += restOf(pieceHours(p, ref));
    });
    Object.keys(terr).forEach(function (k) { terr[k].factor = terr[k].model ? terr[k].took / terr[k].model : 1; });
    var longMin = T.longStop * 60, ratio = (T.span - T.longStop) / Math.max(0.01, est - longStops());
    var html = '<div class="calib-head"><b>Calibration from ' + escapeXml(name) + '</b><button class="icon-btn" id="calib-x">&#x2715;</button></div>' +
      '<table><tr><td>Recorded</td><td><b>' + fmtTime(T.span) + '</b> total: ' + fmtTime(T.moving) + ' moving, ' + fmtTime(T.stopped) + ' short stops, ' +
      fmtTime(T.longStop) + ' long stops (10 min or more)</td></tr>' +
      '<tr><td>Track</td><td>' + fmtKm(T.dist) + ' &middot; &uarr;' + Math.round(T.up) + ' m (same heights as the planner)</td></tr>' +
      '<tr><td>Estimate now</td><td><b>' + fmtTime(est) + '</b> total (' + timeSummary() + ')<br>' +
      'without long stops you were <b>' + Math.round(Math.abs(ratio - 1) * 100) + '% ' + (ratio >= 1 ? 'slower' : 'faster') + '</b> than this</td></tr>';
    var flat = fit ? round(fit.flat, 0.25) : null, climbMin = fit ? Math.max(0.5, Math.round(6000 / fit.climb * 2) / 2) : null, climbR = fit ? 6000 / climbMin : null;
    var descMin = fit ? Math.max(0, Math.round(fit.desc * 2) / 2) : null;
    // how fast height was really gained on steep ground (over 15 %): what people usually mean by "climbing speed"
    var steepV = [], descV = [], flatV = [];
    all.forEach(function (q) {
      if (!normal(q) || q.dist <= 50 || q.took <= 0) return;
      if (q.up / q.dist > 0.15) steepV.push(q.up / q.took);
      if (q.down / q.dist > 0.15) descV.push(q.down / q.took);
      if ((q.up + q.down) / q.dist < 0.04) flatV.push(q.dist / 1000 / q.took);
    });
    var med = function (v) { v.sort(function (a, b) { return a - b; }); return v.length >= 5 ? v[v.length >> 1] : null; };
    var realClimb = med(steepV), realDesc = med(descV), realFlat = med(flatV) || (fit ? fit.flat : null);
    if (fit) html += '<tr><td>Your pace</td><td>flat <b>' + flat.toFixed(2) + ' km/h</b>; each 100 m of climb adds <b>' + climbMin + ' min</b> (Naismith: 10)' +
      (fit.descFitted ? '; each 100 m of steep descent adds <b>' + descMin + ' min</b>' : '') +
      (T.up < 150 ? ' <span class="hint">(little climbing in this track, so this is rough)</span>' : '') +
      (slow.length || Object.keys(terr).length ? ' <span class="hint">(from the normal stretches only)</span>' : '') + '</td></tr>';
    if (realClimb || realDesc) html += '<tr><td>Vertical speed</td><td>on steep ground (over 15 %): ' +
      (realClimb ? '<b>↑' + Math.round(realClimb / 10) * 10 + ' m/h</b> climbing' : '') + (realClimb && realDesc ? ', ' : '') +
      (realDesc ? '<b>↓' + Math.round(realDesc / 10) * 10 + ' m/h</b> descending' : '') + (realFlat ? '; on the flat ' + realFlat.toFixed(1) + ' km/h' : '') + '</td></tr>';
    if (!fit) html += '<tr><td>Your pace</td><td class="hint">Could not separate flat speed and climbing from this recording (too few points or too little variety); the overall correction below still applies.</td></tr>';
    html += '<tr><td>Your stops</td><td>' + (longMin >= 1 ? 'long stops (10 min or more) <b>' + Math.round(longMin) + ' min</b>; ' : '') +
      'short stops about ' + Math.round(restPerH) + ' min per hour of walking' + (fit ? ' (catching breath, regrouping: already inside the pace above)' : '') + '</td></tr>';
    Object.keys(terr).forEach(function (k) {
      html += '<tr><td>' + TERRAIN[k] + '</td><td>' + fmtKm(terr[k].dist) + ' marked took ' + fmtTime(terr[k].took) + ': <b>×' + terr[k].factor.toFixed(1) + '</b> your normal time</td></tr>';
    });
    if (slow.length) html += '<tr><td>Slow stretches</td><td>' + slow.map(function (sl) {
      return (rs.length > 1 ? escapeXml(sl.track) + ': ' : '') + 'km ' + (sl.km0 / 1000).toFixed(1) + '–' + (sl.end / 1000).toFixed(1) + ' took ' + fmtTime(sl.took) + ' (<b>×' + sl.factor.toFixed(1) + '</b>)';
    }).join('<br>') + '<br><span class="hint">Left out of your pace and rests. Bundu bashing or rough? Select it on the profile (or the points on the map) and mark it, then calibrate again to measure your bundu factor.</span></td></tr>';
    html += '</table>';
    var extra = { rest: fit ? 0 : Math.min(40, Math.round(restPerH)), stops: Math.round(longMin / 5) * 5 };
    if (terr.b) extra.bundu = Math.max(1, Math.min(6, round(terr.b.factor, 0.1)));
    if (terr.r) extra.rough = Math.max(1, Math.min(3, round(terr.r.factor, 0.1)));
    var extraTxt = (extra.rest ? ', short rests ' + extra.rest + ' min/h' : '') + (extra.stops ? ', long stops ' + extra.stops + ' min' : '') +
      (extra.bundu ? ', bundu ×' + extra.bundu.toFixed(1) : '') + (extra.rough ? ', rough ×' + extra.rough.toFixed(1) : '');
    html += '<div class="btns">' +
      (fit ? '<button id="calib-fit" title="Naismith method with your own flat speed, climb and descent times">Use flat ' + flat.toFixed(2) + ' km/h, +' + climbMin + ' min per 100 m up' +
        (fit.descFitted ? ', +' + descMin + ' min per 100 m steep down' : '') + extraTxt + '</button>' : '') +
      (realClimb && realDesc && realFlat ? '<button id="calib-din" title="DIN 33466: your flat speed and your vertical speeds up and down">Use DIN 33466 with your speeds: ' + (Math.round(realFlat * 4) / 4).toFixed(2) + ' km/h, ↑' + Math.round(realClimb / 10) * 10 + ', ↓' + Math.round(realDesc / 10) * 10 + ' m/h' + extraTxt + '</button>' : '') +
      '<button id="calib-factor" title="Keep the current method and speeds; set the pace factor so it matches">Just set pace factor ×' + (timeCfg.factor * ratio).toFixed(2) + '</button></div>' +
      '<p class="hint">More recorded tracks (several hikes, ups and downs) give a better fit: use "Calibrate from all recorded tracks".</p>';
    box.innerHTML = html; box.hidden = false;
    $('calib-x').onclick = function () { box.hidden = true; };
    var apply = function (cfg) {
      Object.assign(timeCfg, cfg); saved.timeCfg = timeCfg; persist();
      ['method', 'flat', 'climb', 'desc', 'factor', 'rest', 'stops', 'rough', 'bundu', 'up', 'down'].forEach(function (k) { var el = $('tm-' + k); if (el) { el.value = k === 'climb' ? climbMinutes(timeCfg.climb) : timeCfg[k]; el.dispatchEvent(new Event('input')); } });
      box.hidden = true; toast('Time estimate updated: ' + timeSummary(), 5000);
    };
    if (fit) $('calib-fit').onclick = function () {
      apply(Object.assign({ method: 'naismith', flat: flat, climb: climbR, desc: fit.descFitted ? descMin : 0, factor: 1 }, extra));
    };
    if ($('calib-din')) $('calib-din').onclick = function () {
      apply(Object.assign({ method: 'din', flat: Math.max(2, Math.min(7, Math.round(realFlat * 4) / 4)), up: Math.round(realClimb / 10) * 10, down: Math.round(realDesc / 10) * 10, factor: 1 }, extra, { rest: 0 }));
    };
    $('calib-factor').onclick = function () { apply({ factor: Math.max(0.6, Math.min(2, round(timeCfg.factor * ratio, 0.05))) }); };
  }

  /** Naismith's climb term as minutes added per 100 m of ascent (600 m/h of 'climb time' = +10 min per 100 m). */
  function climbMinutes(mPerH) { return Math.round(6000 / mPerH * 2) / 2; }
  function timeSummary() {
    var m = { naismith: 'Naismith', langmuir: 'Naismith + Langmuir', tobler: 'Tobler', din: 'DIN 33466' }[timeCfg.method];
    return m + ' · ' + timeCfg.flat + ' km/h' +
      (timeCfg.method === 'din' ? ' · ↑' + timeCfg.up + ' ↓' + timeCfg.down + ' m/h' : timeCfg.method === 'tobler' ? '' : ' · +' + climbMinutes(timeCfg.climb) + ' min/100 m up') +
      (timeCfg.method !== 'din' && timeCfg.method !== 'tobler' && timeCfg.desc ? ' · +' + timeCfg.desc + ' min/100 m steep down' : '') +
      (timeCfg.factor !== 1 ? ' · ×' + timeCfg.factor : '') + (timeCfg.rest ? ' · +' + timeCfg.rest + ' min/h rests' : '') +
      (timeCfg.stops ? ' · +' + timeCfg.stops + ' min long stops' : '');
  }
  function sectionStats(i0, i1) {
    var e = prof.e, min = Infinity, max = -Infinity;
    for (var i = i0; i <= i1; i++) { if (e[i] < min) min = e[i]; if (e[i] > max) max = e[i]; }
    var c = climb(e, i0, i1), len = prof.d[i1] - prof.d[i0];
    return { len: len, up: c.up, down: c.down, min: min, max: max, avg: len ? (e[i1] - e[i0]) / len * 100 : 0, time: walkTime(i0, i1) };
  }
  function renderStats() {
    var el = $('stats');
    if (!prof || !prof.d.length) { el.innerHTML = pts.length === 1 ? '<div><span>Start set</span><b>&ndash;</b></div>' : ''; setHint(); return; }
    var s = sectionStats(0, prof.d.length - 1);
    // steepest sustained gradient over 100 m (shorter windows mostly measure DEM noise at cliffs)
    var steep = 0, W = 100 / STEP;
    for (var i = W; i < prof.e.length; i++) { var g = Math.abs(prof.e[i] - prof.e[i - W]) / (prof.d[i] - prof.d[i - W] || 1) * 100; if (g > steep) steep = g; }
    el.innerHTML =
      '<div title="Distance"><span>Dist.</span><b>' + fmtKm(s.len) + '</b></div>' +
      '<div title="Estimated time: ' + timeSummary() + ' (change under Time estimate)"><span>Time</span><b>' + fmtTime(s.time + longStops()) + '</b></div>' +
      '<div title="Total ascent"><span>Ascent</span><b>&uarr;' + Math.round(s.up) + '</b></div>' +
      '<div title="Total descent"><span>Descent</span><b>&darr;' + Math.round(s.down) + '</b></div>' +
      '<div title="Highest point (m)"><span>High</span><b>' + Math.round(s.max) + '</b></div>' +
      '<div title="Lowest point (m)"><span>Low</span><b>' + Math.round(s.min) + '</b></div>' +
      '<div title="Steepest gradient sustained over 100 m"><span>Steep</span><b>' + Math.round(steep) + '%</b></div>' +
      '<div title="Number of points in the line"><span>Points</span><b>' + pts.length + '</b></div>' +
      '<p class="stats-src">Heights: ' + prof.source + (prof.progress ? ' &middot; ' + prof.progress : '') + ' &middot; metres</p>';
    if (typeof renderLines === 'function' && linesLoaded) { var stEl = document.querySelector('#lines-list li.active .ln-stats'); if (stEl) stEl.textContent = lineStatsText(activeLine()); }
    $('pp-title').textContent = fmtKm(s.len) + '  ↑' + Math.round(s.up) + ' m  ↓' + Math.round(s.down) + ' m' + (prof.progress ? '  · ' + prof.progress : '');
    setHint();
  }

  // ---- chart ----
  var chartEl = $('chart'), hoverMarker = null;
  var cg = null;   // chart geometry for hit-testing
  var sel = null;  // { a, b } sample indices
  function gradeColor(g) {
    g = Math.abs(g);
    return g < 5 ? '#7cb342' : g < 15 ? '#fdd835' : g < 25 ? '#fb8c00' : g < 40 ? '#e53935' : '#6a1b9a';
  }
  function niceStep(range, n) {
    var raw = range / n, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
    return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
  }
  // ======================================================================
  //  Speed vs slope: every ~100 m of moving on recorded tracks as a dot, with the time-estimate model as a curve
  // ======================================================================
  /** ~100 m pieces of a recorded track: slope (%) and moving speed (km/h); computed once, then drawChart() runs again. */
  function speedPieces(l, trackPts) {
    var key = trackPts.length + ':' + trackPts[0] + ':' + trackPts[trackPts.length - 1];
    if (l._speed && l._speed.key === key) return l._speed.v;
    if (l._speedBusy === key) return null;
    l._speedBusy = key;
    loadDem(trackPts).then(function () {
      var P = trackPts, n = P.length, t = l.times.map(function (x) { return new Date(x).getTime(); });
      var e = P.map(function (q) { var v = elevSync(q[0], q[1]); return isNaN(v) ? 0 : v; });
      var es = e.map(function (_, i) { var a = Math.max(0, i - 2), b = Math.min(n - 1, i + 2), s2 = 0; for (var k = a; k <= b; k++) s2 += e[k]; return s2 / (b - a + 1); });
      var stop = new Uint8Array(n);
      for (var a = 0; a < n - 1; ) {
        var b = a;
        while (b + 1 < n && dist(P[a], P[b + 1]) <= 25 && Math.abs(es[b + 1] - es[a]) <= 8) b++;
        if (b > a && (t[b] - t[a]) / 1000 >= 120) { for (var q = a + 1; q <= b; q++) stop[q] = 1; a = b; } else a++;
      }
      var out = [], i0 = 0, dd = 0, mv = 0, cumD = 0;
      for (var i = 1; i < n; i++) {
        var seg = dist(P[i - 1], P[i]), dt = (t[i] - t[i - 1]) / 3600000;
        cumD += seg;
        if (!(dt >= 0)) continue;
        if (!stop[i]) { dd += seg; mv += dt; }
        if (dd >= 100 || i === n - 1) {
          var dh = es[i] - es[i0];
          if (dd >= 50 && mv > 20 / 3600) {
            var v = dd / 1000 / mv, g = dh / dd * 100;
            if (v < 10 && Math.abs(g) < 80) out.push({ g: g, v: v, d: dd, a: i0, b: i, at: cumD / 1000 });
          }
          i0 = i; dd = 0; mv = 0;
        }
      }
      l._speed = { key: key, v: out }; l._speedBusy = null;
      drawChart();
    });
    return null;
  }
  var speedState = null, speedHL = L.layerGroup().addTo(map), speedHLDot = null;
  /** Light yellow at the start of a track to dark purple at the end. */
  function posColor(f) {
    var stops = [[253, 231, 37], [94, 201, 98], [33, 145, 140], [59, 82, 139], [68, 1, 84]];
    f = Math.max(0, Math.min(1, f)) * (stops.length - 1);
    var i = Math.min(stops.length - 2, Math.floor(f)), t = f - i, a = stops[i], b = stops[i + 1];
    return 'rgb(' + [0, 1, 2].map(function (k) { return Math.round(a[k] + (b[k] - a[k]) * t); }).join(',') + ')';
  }
  /** Show piece k of series si on the map (and enlarge its dot); zoom there if asked. si < 0 clears. */
  function speedHighlight(si, k, zoom) {
    speedHL.clearLayers();
    if (speedHLDot) { speedHLDot.setAttribute('r', 3); speedHLDot.setAttribute('stroke', 'transparent'); speedHLDot.setAttribute('stroke-width', 7); speedHLDot = null; }
    var st = speedState;
    if (!st) return;
    if (si < 0) { st.tip.hidden = true; return; }
    var sr = st.series[si], q = sr && sr.p && sr.p[k];
    if (!q) return;
    var seg = sr.pts.slice(q.a, q.b + 1);
    // the track's own colour, made thicker with a dark outline (a different colour could be taken for another track)
    L.polyline(seg, { color: '#000', weight: 12, opacity: 0.6, interactive: false }).addTo(speedHL);
    L.polyline(seg, { color: '#fff', weight: 9, opacity: 0.9, interactive: false }).addTo(speedHL);
    L.polyline(seg, { color: sr.color, weight: 6, opacity: 1, interactive: false, className: 'spd-hl' }).addTo(speedHL);
    var dot = chartEl.querySelector('circle.spd[data-s="' + si + '"][data-k="' + k + '"]');
    if (dot) {
      dot.setAttribute('r', 6); dot.setAttribute('stroke', '#000'); dot.setAttribute('stroke-width', 1.5); speedHLDot = dot;
      dot.parentNode.appendChild(dot);      // on top of the others
      var vert = q.v * q.g * 10;      // metres of height per hour
      st.tip.textContent = sr.name + ': ' + (q.g > 0 ? '+' : '') + Math.round(q.g) + '% · ' + q.v.toFixed(1) + ' km/h' +
        (Math.abs(q.g) >= 5 ? ' · ' + (vert > 0 ? '↑' : '↓') + Math.round(Math.abs(vert) / 10) * 10 + ' m/h' : '') + ' · at ' + q.at.toFixed(1) + ' km' + (zoom ? '' : ' (click to zoom there)');
      st.tip.hidden = false;
      var cx = +dot.getAttribute('cx'), vb = chartEl.querySelector('svg').viewBox.baseVal, scale = chartEl.clientWidth / vb.width;
      st.tip.style.left = Math.min(chartEl.clientWidth - st.tip.offsetWidth - 4, Math.max(4, cx * scale + 10)) + 'px';
    }
    if (zoom) map.fitBounds(L.latLngBounds(seg).pad(1.5), { maxZoom: 17 });
  }
  // the other way: in the Speed vs slope view, hovering a track on the map highlights the matching dot
  var speedMapTimer = null;
  map.on('mousemove', function (e) {
    if ((saved.ppView || 'profile') !== 'speed' || !speedState || $('profile-panel').classList.contains('collapsed')) return;
    if (speedMapTimer) return;
    speedMapTimer = setTimeout(function () { speedMapTimer = null; }, 60);
    var cp = e.containerPoint, best = null;
    speedState.series.forEach(function (sr, si) {
      (sr.p || []).forEach(function (q, k) {
        var mid = sr.pts[Math.round((q.a + q.b) / 2)]; if (!mid) return;
        var dpx = map.latLngToContainerPoint(mid).distanceTo(cp);
        if (dpx < 18 && (!best || dpx < best.d)) best = { d: dpx, si: si, k: k };
      });
    });
    if (best) speedHighlight(best.si, best.k, false);
    else if (speedHLDot) speedHighlight(-1);
  });

  /** Moving speed (km/h) the current time settings assume on a slope of g %. */
  function modelSpeed(g) {
    var c = timeCfg, hPerKm;
    if (c.method === 'din') {
      var th = 1 / c.flat, tv = g > 0 ? g * 10 / c.up : -g * 10 / c.down;
      hPerKm = Math.max(th, tv) + Math.min(th, tv) / 2;
    } else if (c.method === 'tobler') {
      var k = c.flat / (6 * Math.exp(-3.5 * 0.05));
      hPerKm = 1 / (k * 6 * Math.exp(-3.5 * Math.abs(g / 100 + 0.05)));
    } else {
      hPerKm = 1 / c.flat + Math.max(0, g) * 10 / c.climb;
      if (g < 0 && -g / 100 > STEEP_DOWN) hPerKm += -g * 10 / 100 * (c.desc || 0) / 60;
      if (c.method === 'langmuir' && g < 0) {
        var deg = Math.atan(-g / 100) * 180 / Math.PI, drop = -g * 10;
        if (deg >= 5 && deg <= 12) hPerKm -= Math.min(drop / 300 * (10 / 60), 1 / c.flat / 3); else if (deg > 12) hPerKm += drop / 300 * (10 / 60);
      }
    }
    return 1 / (hPerKm * c.factor);
  }
  function drawSpeedChart(W, H) {
    var series = [], al = activeLine();
    if (al && al.times && al.times.length === pts.length) series.push({ l: al, pts: pts, color: al.color, name: al.name });
    lines.forEach(function (l) {
      if (l.id !== activeId && l.visible && l.inProfile && l.times && l.times.length === l.pts.length) series.push({ l: l, pts: l.pts, color: l.color, name: l.name });
    });
    var lg = $('pp-lines'); lg.innerHTML = '';
    if (!series.length) {
      chartEl.innerHTML = '<p class="hint" style="padding:8px">Edit a recorded track (a GPX with timestamps), or tick &#x1F4C8; on recorded tracks in the Lines list, to see your speed against the slope.</p>';
      return;
    }
    var pending = false;
    series.forEach(function (sr) { sr.p = speedPieces(sr.l, sr.pts); if (!sr.p) pending = true; });
    if (pending && series.every(function (sr) { return !sr.p; })) { chartEl.innerHTML = '<p class="hint" style="padding:8px">Measuring speeds…</p>'; return; }
    var m = { l: 40, r: 12, t: 8, b: 22 }, w = W - m.l - m.r, h = H - m.t - m.b;
    var G0 = -45, G1 = 45;
    // up the side: speed along the path (km/h), or vertical speed (metres of height per hour, negative going down)
    var vert = saved.speedY === 'vertical';
    var val = function (q) { return vert ? q.v * q.g * 10 : q.v; };
    var vMin = 0, vMax = vert ? 400 : 6;
    series.forEach(function (sr) { (sr.p || []).forEach(function (q) { var y = val(q); if (y > vMax) vMax = y; if (y < vMin) vMin = y; }); });
    if (vert) { vMax = Math.min(2000, Math.ceil(vMax / 100) * 100); vMin = Math.max(-2500, Math.floor(vMin / 100) * 100); }
    else vMax = Math.min(10, Math.ceil(vMax + 0.5));
    var X = function (g) { return m.l + (Math.max(G0, Math.min(G1, g)) - G0) / (G1 - G0) * w; };
    var Y = function (v) { v = Math.max(vMin, Math.min(vMax, v)); return m.t + h - (v - vMin) / (vMax - vMin) * h; };
    var s = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '">';
    var ystep = vert ? niceStep(vMax - vMin, Math.max(2, Math.floor(h / 30))) : 1;
    for (var v = Math.ceil(vMin / ystep) * ystep; v <= vMax; v += ystep) s += '<line x1="' + m.l + '" x2="' + (m.l + w) + '" y1="' + Y(v) + '" y2="' + Y(v) + '" stroke="' + (v === 0 && vert ? '#bbb' : '#eee') + '"/><text x="' + (m.l - 4) + '" y="' + (Y(v) + 4) + '" font-size="11" text-anchor="end" fill="#666">' + v + '</text>';
    for (var g = -40; g <= 40; g += 10) s += '<line x1="' + X(g) + '" x2="' + X(g) + '" y1="' + m.t + '" y2="' + (m.t + h) + '" stroke="' + (g ? '#eee' : '#bbb') + '"/><text x="' + X(g) + '" y="' + (H - 6) + '" font-size="11" text-anchor="middle" fill="#666">' + (g > 0 ? '+' : '') + g + '%</text>';
    s += '<text x="' + (m.l + 4) + '" y="' + (m.t + 11) + '" font-size="11" fill="#666">' + (vert ? 'vertical m/h (up +, down \u2212)' : 'km/h along the path') + '</text>';
    s += '<text x="' + (m.l + w - 4) + '" y="' + (m.t + h - 4) + '" font-size="11" fill="#999" text-anchor="end">steeper up →</text><text x="' + (m.l + 4) + '" y="' + (m.t + h - 4) + '" font-size="11" fill="#999">← steeper down</text>';
    // dots, then each track's median per 5 % band, then the model
    var byPos = saved.speedColor === 'position';
    series.forEach(function (sr) { sr.len = sr.p && sr.p.length ? sr.p[sr.p.length - 1].at : 0; });
    series.forEach(function (sr, si) {
      (sr.p || []).forEach(function (q, k) {
        var fill = byPos ? posColor(q.at / (sr.len || 1)) : sr.color;
        s += '<circle class="spd" data-s="' + si + '" data-k="' + k + '" cx="' + X(q.g).toFixed(1) + '" cy="' + Y(val(q)).toFixed(1) + '" r="3" fill="' + fill + '" fill-opacity="' + (byPos ? 0.85 : 0.45) + '" stroke="transparent" stroke-width="7"></circle>';
      });
    });
    series.forEach(function (sr) {
      if (!sr.p) return;
      var bins = {};
      sr.p.forEach(function (q) { var k = Math.round(q.g / 5) * 5; (bins[k] = bins[k] || []).push(val(q)); });
      var ks = Object.keys(bins).map(Number).filter(function (k) { return bins[k].length >= 3 && k >= G0 && k <= G1; }).sort(function (a, b) { return a - b; });
      var path = '';
      ks.forEach(function (k, i) { var a = bins[k].sort(function (x, y) { return x - y; }); path += (i ? 'L' : 'M') + X(k).toFixed(1) + ',' + Y(a[a.length >> 1]).toFixed(1); });
      if (path) s += '<path d="' + path + '" fill="none" stroke="' + sr.color + '" stroke-width="2.5"><title>' + escapeXml(sr.name) + ': typical speed per 5 % of slope</title></path>';
    });
    var mp = '';
    for (g = G0; g <= G1; g += 1) mp += (g === G0 ? 'M' : 'L') + X(g).toFixed(1) + ',' + Y(vert ? modelSpeed(g) * g * 10 : modelSpeed(g)).toFixed(1);
    s += '<path d="' + mp + '" fill="none" stroke="#1a237e" stroke-width="2" stroke-dasharray="6 4"><title>Time estimate model: ' + escapeXml(timeSummary()) + '</title></path>';
    s += '</svg>';
    chartEl.innerHTML = s;
    series.forEach(function (sr) {
      var sp = document.createElement('span'); sp.className = 'pp-chip';
      sp.innerHTML = '<i></i>'; sp.querySelector('i').style.background = sr.color;
      sp.appendChild(document.createTextNode(sr.name + (sr.p ? ' (' + sr.p.length + ')' : ' …'))); lg.appendChild(sp);
    });
    var ms = document.createElement('span'); ms.className = 'pp-chip'; ms.title = timeSummary();
    ms.innerHTML = '<i style="background:repeating-linear-gradient(90deg,#1a237e 0 4px,transparent 4px 7px)"></i>model'; lg.appendChild(ms);
    // colour choice, and the link between dots and the map
    var cs = document.createElement('label'); cs.className = 'pp-chip'; cs.title = 'Colour the dots by track, or by how far along the track they are (light: start, dark: end)';
    var ys = document.createElement('label'); ys.className = 'pp-chip'; ys.title = 'Speed along the path, or vertical speed (height gained or lost per hour)';
    ys.innerHTML = 'Show <select><option value="path">km/h along path</option><option value="vertical">vertical m/h</option></select>';
    ys.querySelector('select').value = vert ? 'vertical' : 'path';
    ys.querySelector('select').onchange = function () { saved.speedY = this.value; persist(); drawChart(); };
    lg.appendChild(ys);
    cs.innerHTML = 'Dots <select><option value="track">by track</option><option value="position">by position</option></select>' +
      (byPos ? ' <i class="pos-bar"></i>start\u2192end' : '');
    cs.querySelector('select').value = byPos ? 'position' : 'track';
    cs.querySelector('select').onchange = function () { saved.speedColor = this.value; persist(); drawChart(); };
    lg.appendChild(cs);
    var tip = document.createElement('div'); tip.className = 'tip'; tip.hidden = true; chartEl.appendChild(tip);
    speedState = { series: series, tip: tip };
    var svg = chartEl.querySelector('svg');
    svg.addEventListener('mouseover', function (e) { var c = e.target.closest && e.target.closest('circle.spd'); if (c) speedHighlight(+c.dataset.s, +c.dataset.k, false); });
    svg.addEventListener('mouseout', function (e) { if (e.target.closest && e.target.closest('circle.spd')) speedHighlight(-1); });
    svg.addEventListener('click', function (e) { var c = e.target.closest && e.target.closest('circle.spd'); if (c) speedHighlight(+c.dataset.s, +c.dataset.k, true); });
  }

  var chartZoom = null, zoomRaf = 0;     // { f0, f1 }: the part of the line shown on the profile (fractions)
  function setChartZoom(f0, f1, keepWidth) {
    var wd = f1 - f0;
    if (f0 < 0) { f0 = 0; f1 = keepWidth ? wd : f1; }
    if (f1 > 1) { f1 = 1; f0 = keepWidth ? 1 - wd : f0; }
    f0 = Math.max(0, f0);
    chartZoom = f1 - f0 >= 0.999 ? null : { f0: f0, f1: f1 };
    if (!zoomRaf) zoomRaf = requestAnimationFrame(function () { zoomRaf = 0; drawChart(); updateZoomButtons(); });
  }
  function updateZoomButtons() {
    var b = $('pp-zoom-reset'); if (b) b.hidden = !chartZoom;
  }
  if ($('pp-zoom-reset')) $('pp-zoom-reset').onclick = function () { setChartZoom(0, 1); };
  function zoomToSelection() {
    if (!sel || !cg || !cg.total) return;
    var a = cg.ax[sel.a] / cg.total, b = cg.ax[sel.b] / cg.total, pad = (b - a) * 0.08;
    setChartZoom(a - pad, b + pad);
  }
  function drawChart() {
    var W = chartEl.clientWidth, H = chartEl.clientHeight;
    var view = saved.ppView || 'profile';
    document.querySelectorAll('.pp-view button').forEach(function (b) { b.classList.toggle('active', b.dataset.v === view); });
    if ($('pp-cmp-wrap')) $('pp-cmp-wrap').hidden = true;
    var gl = document.querySelector('.pp-head .legend'); if (gl) gl.style.display = view === 'speed' ? 'none' : '';
    if (view !== 'speed') { speedState = null; speedHL.clearLayers(); speedHLDot = null; }
    if (view === 'speed') { chartEl.innerHTML = ''; cg = null; speedState = null; speedHLDot = null; if (W && H) drawSpeedChart(W, H); return; }
    chartEl.innerHTML = '';
    cg = null;
    var extra = profileOverlays();
    renderOverlayLegend(extra);
    if ((!prof && !extra.length) || !W || !H) {
      if (W && H) chartEl.innerHTML = '<p class="hint" style="padding:8px">Draw or route a line to see its elevation profile.</p>';
      return;
    }
    var tm = prof && prof.d.length ? walkedTimes() : null;     // the line being edited is a recording: walked vs estimated time
    var timed = extra.filter(function (o) { return o.walked; });
    // horizontal axis: distance, effort km, or time (walked for recordings, estimated for a plan)
    var nAct = prof ? prof.d.length : 0;
    var mode = extra.length || tm ? cmpMode() : 'distance';
    if (mode === 'location' && (!nAct || !extra.length)) mode = 'distance';
    if (mode === 'time' && !nAct && !timed.length) mode = 'distance';
    var anyTime = mode !== 'time' && (!!tm || timed.length > 0);
    var m = { l: 44, r: anyTime ? 44 : 10, t: 8, b: 20 }, w = W - m.l - m.r, h = H - m.t - m.b;
    // a planned line compared with recorded overlay tracks: show the plan's estimate too
    var planEst = !tm && timed.length && prof && prof.d.length ? estimateCurve() : null;
    if (tm || planEst) {
      var lg = $('pp-lines'), sp = document.createElement('span');
      sp.className = 'pp-chip'; sp.title = 'Right-hand axis: hours since the start';
      sp.innerHTML = (tm && mode !== 'time' ? '<i style="background:#1a237e"></i>walked time ' : '') + '<i style="background:repeating-linear-gradient(90deg,#1a237e 0 4px,transparent 4px 7px)"></i>estimate';
      lg.appendChild(sp);
    }
    var d = prof ? prof.d : [], e = prof ? prof.e : [], n = d.length;
    var ax = mode === 'effort' && n ? effortArray(prof) : mode === 'time' && n ? (tm ? tm.walked : estimateCurve()) : d, total = n ? ax[n - 1] : 0;
    $('pp-cmp-wrap').hidden = !(extra.length || tm);
    var timeOpt = $('pp-cmp').querySelector('option[value=time]'); if (timeOpt) timeOpt.disabled = !(tm || timed.length);
    var lo = Infinity, hi = -Infinity;
    // zoomed in: the part shown, as fractions of the whole width (heights scale to that part)
    var zf0 = chartZoom ? chartZoom.f0 : 0, zf1 = chartZoom ? chartZoom.f1 : 1;
    var inView = function (x, tot) { return !chartZoom || (x >= zf0 * tot && x <= zf1 * tot); };
    var totalPre = n ? ax[n - 1] : 0;
    extra.forEach(function (o) {
      o.x = mode === 'effort' ? effortArray(o.src) : mode === 'location' ? locationArray(o) : mode === 'time' ? (o.walked || o.d.map(function () { return NaN; })) : o.d;
      // walked time: by location, counted from where the track joins this line (either direction)
      o.tw = o.walked;
      if (o.walked && mode === 'location') {
        var kMin = -1;
        o.x.forEach(function (x, k) { if (isFinite(x) && (kMin < 0 || x < o.x[kMin])) kMin = k; });
        var tRef = kMin >= 0 ? o.walked[kMin] : 0;
        o.tw = o.walked.map(function (t, k) { return isFinite(o.x[k]) ? Math.abs(t - tRef) : NaN; });
      }
      if (mode !== 'location' && isFinite(o.x[o.x.length - 1])) total = Math.max(total, o.x[o.x.length - 1]);
    });
    total = total || 1;
    for (var i = 0; i < n; i++) if (inView(ax[i], total)) { if (e[i] < lo) lo = e[i]; if (e[i] > hi) hi = e[i]; }
    extra.forEach(function (o) {
      for (var q = 0; q < o.e.length; q++) if ((mode !== 'location' || isFinite(o.x[q])) && inView(o.x[q], total)) { if (o.e[q] < lo) lo = o.e[q]; if (o.e[q] > hi) hi = o.e[q]; }
    });
    if (!isFinite(lo)) { lo = 0; hi = 100; }
    total = total || 1;
    var pad = Math.max(10, (hi - lo) * 0.08); lo = Math.floor((lo - pad) / 10) * 10; hi = Math.ceil((hi + pad) / 10) * 10;
    var v0 = zf0 * total, v1 = zf1 * total, span = v1 - v0;
    var X = function (v) { return m.l + (v - v0) / span * w; }, Y = function (v) { return m.t + h - (v - lo) / (hi - lo) * h; };
    var s = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '">' +
      '<defs><clipPath id="plot-clip"><rect x="' + m.l + '" y="' + (m.t - 6) + '" width="' + w + '" height="' + (h + 6) + '"/></clipPath></defs>';
    // grid
    var ys = niceStep(hi - lo, Math.max(2, Math.floor(h / 35)));
    for (var yv = Math.ceil(lo / ys) * ys; yv <= hi; yv += ys)
      s += '<line x1="' + m.l + '" x2="' + (m.l + w) + '" y1="' + Y(yv) + '" y2="' + Y(yv) + '" stroke="#eee"/><text x="' + (m.l - 4) + '" y="' + (Y(yv) + 4) + '" font-size="11" text-anchor="end" fill="#666">' + yv + '</text>';
    var xs = mode === 'time' ? [1 / 60, 1 / 12, 0.25, 0.5, 1, 2, 3, 4, 6, 12].filter(function (st) { return span / st <= Math.max(2, Math.floor(w / 70)); })[0] || 12 : niceStep(span, Math.max(2, Math.floor(w / 80)));
    for (var xv = Math.ceil(v0 / xs - 1e-9) * xs; xv <= v1 + 1e-6; xv += xs)
      s += '<line x1="' + X(xv) + '" x2="' + X(xv) + '" y1="' + m.t + '" y2="' + (m.t + h) + '" stroke="#eee"/><text x="' + X(xv) + '" y="' + (H - 5) + '" font-size="11" text-anchor="middle" fill="#666">' + (mode === 'time' ? fmtTime(xv) : mode === 'effort' ? +(xv / 1000).toFixed(span < 3000 ? 2 : 1) + ' ekm' : total < 2000 || span < 1500 ? Math.round(xv) + ' m' : +(xv / 1000).toFixed(2) + ' km') + '</text>';
    s += '<g clip-path="url(#plot-clip)">';
    // gradient-coloured fill, in ~50 m (at least 1 px) bins
    var bin = Math.max(chartZoom ? 1 : 5, Math.ceil(span / w / STEP));
    for (var a = 0; a < n - 1; a += bin) {
      if (chartZoom && (ax[Math.min(n - 1, a + bin)] < v0 || ax[a] > v1)) continue;
      var b2 = Math.min(n - 1, a + bin), g = (e[b2] - e[a]) / ((d[b2] - d[a]) || 1) * 100, poly = '';
      for (var k = a; k <= b2; k++) poly += X(ax[k]).toFixed(1) + ',' + Y(e[k]).toFixed(1) + ' ';
      poly += X(ax[b2]).toFixed(1) + ',' + (m.t + h) + ' ' + X(ax[a]).toFixed(1) + ',' + (m.t + h);
      s += '<polygon points="' + poly + '" fill="' + gradeColor(g) + '" fill-opacity="0.55"/>';
    }
    var path = '';
    for (var j = 0; j < n; j++) path += (j ? 'L' : 'M') + X(ax[j]).toFixed(1) + ',' + Y(e[j]).toFixed(1);
    if (n) s += '<path d="' + path + '" fill="none" stroke="#333" stroke-width="1.2"/>';
    if (mode === 'time' && tm) {
      var ep = '';
      for (var qe = 0; qe < n; qe++) ep += (qe ? 'L' : 'M') + X(tm.est[qe]).toFixed(1) + ',' + Y(e[qe]).toFixed(1);
      s += '<path d="' + ep + '" fill="none" stroke="#1a237e" stroke-width="1.6" stroke-dasharray="5 4"><title>Where the estimate (' + escapeXml(timeSummary()) + ') would have you at each time</title></path>';
    }
    // other lines ticked "Profile", drawn on the same distance axis
    extra.forEach(function (o) {
      var stepI = Math.max(1, Math.floor(o.d.length / (w * 2)));
      s += '<path d="' + gappedPath(o.x, o.e, X, Y, mode === 'location' ? Math.max(150, total * 0.05) : Infinity, stepI) + '" fill="none" stroke="' + o.color + '" stroke-width="2" stroke-opacity="0.9"/>';
    });
    if (anyTime) {
      // one time axis on the right (hours since the start) for every recorded line shown
      var tMax = 0;
      if (tm) tMax = Math.max(tm.walked[n - 1], tm.est[n - 1]);
      if (planEst) tMax = Math.max(tMax, planEst[n - 1]);
      timed.forEach(function (o) { o.tw.forEach(function (t) { if (isFinite(t) && t > tMax) tMax = t; }); });
      tMax = tMax * 1.04 || 1;
      var tMin = 0;
      if (chartZoom) {          // zoomed in: the time scale covers the part shown
        var tLo = Infinity, tHi = -Infinity, look = function (arr, xs) { if (!arr) return; for (var q = 0; q < arr.length; q++) if (isFinite(arr[q]) && inView(xs[q], total)) { tLo = Math.min(tLo, arr[q]); tHi = Math.max(tHi, arr[q]); } };
        if (tm) { look(tm.walked, ax); look(tm.est, ax); }
        if (planEst) look(planEst, ax);
        timed.forEach(function (o) { look(o.tw, o.x); });
        if (isFinite(tLo) && tHi > tLo) { var tp = (tHi - tLo) * 0.06; tMin = Math.max(0, tLo - tp); tMax = tHi + tp; }
      }
      var TY = function (v) { return m.t + h - (v - tMin) / (tMax - tMin) * h; };
      var ts = [1 / 60, 1 / 12, 0.25, 0.5, 1, 2, 3, 6].filter(function (st) { return (tMax - tMin) / st <= Math.max(2, Math.floor(h / 30)); })[0] || niceStep(tMax - tMin, Math.max(2, Math.floor(h / 35)));
      for (var tv = Math.ceil(tMin / ts - 1e-9) * ts; tv <= tMax; tv += ts)
        s += '<text x="' + (m.l + w + 4) + '" y="' + (TY(tv) + 4) + '" font-size="11" fill="#1a237e">' + fmtTime(tv) + '</text>';
      // overlay tracks' walked time: dotted, in their own colour
      timed.forEach(function (o) {
        var stepI = Math.max(1, Math.floor(o.d.length / (w * 2)));
        var op = gappedPath(o.x, o.tw, X, TY, mode === 'location' ? Math.max(150, total * 0.05) : Infinity, stepI);
        s += '<path d="' + op + '" fill="none" stroke="' + o.color + '" stroke-width="2" stroke-dasharray="1.5 3" stroke-linecap="round"><title>' + escapeXml(o.name) + ': walked time</title></path>';
      });
      if (planEst) {
        var pp = '';
        for (var q2 = 0; q2 < n; q2++) pp += (q2 ? 'L' : 'M') + X(ax[q2]).toFixed(1) + ',' + TY(planEst[q2]).toFixed(1);
        s += '<path d="' + pp + '" fill="none" stroke="#1a237e" stroke-width="1.5" stroke-dasharray="5 4" opacity="0.8"><title>Estimated time for this line (' + escapeXml(timeSummary()) + ')</title></path>';
      }
    }
    if (prof && prof.k && prof.k.length === n) {
      // hatching: dense for bundu bashing, sparse for rough
      s += '<defs><pattern id="hatch-b" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="#333" stroke-width="1.3" stroke-opacity="0.35"/></pattern>' +
        '<pattern id="hatch-r" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="12" stroke="#333" stroke-width="1.2" stroke-opacity="0.3"/></pattern></defs>';
      for (var ti = 1; ti < n; ti++) {
        var tk = prof.k[ti]; if (!tk) continue;
        var tj = ti; while (tj + 1 < n && prof.k[tj + 1] === tk) tj++;
        var tx0 = X(ax[ti - 1]), tx1 = X(ax[tj]);
        s += '<rect x="' + tx0.toFixed(1) + '" y="' + m.t + '" width="' + Math.max(1, tx1 - tx0).toFixed(1) + '" height="' + h + '" fill="url(#hatch-' + tk + ')"><title>' +
          TERRAIN[tk] + ' (×' + terrainFactor(tk) + ' time), ' + fmtKm(prof.d[tj] - prof.d[ti - 1]) + '</title></rect>';
        ti = tj;
      }
    }
    if (tm) {
      tm.stops.forEach(function (st) {
        var x0 = X(ax[st.i0]), x1 = Math.max(X(ax[st.i1]), x0 + 2);
        s += '<rect x="' + x0.toFixed(1) + '" y="' + m.t + '" width="' + (x1 - x0).toFixed(1) + '" height="' + h + '" fill="#1a237e" fill-opacity="0.13"><title>Stopped ' + Math.round(st.min) + ' min</title></rect>';
      });
      if (mode !== 'time') {        // by time, the horizontal axis already is the walked time
        var pw = '', pe = '';
        for (var q = 0; q < n; q++) { pw += (q ? 'L' : 'M') + X(ax[q]).toFixed(1) + ',' + TY(tm.walked[q]).toFixed(1); pe += (q ? 'L' : 'M') + X(ax[q]).toFixed(1) + ',' + TY(tm.est[q]).toFixed(1); }
        s += '<path d="' + pe + '" fill="none" stroke="#1a237e" stroke-width="1.5" stroke-dasharray="5 4" opacity="0.8"><title>Estimated time (' + escapeXml(timeSummary()) + ')</title></path>';
        s += '<path d="' + pw + '" fill="none" stroke="#1a237e" stroke-width="2"><title>Walked time (recorded)</title></path>';
      }
    }
    if (prof && n) Planner.chartLayers.forEach(function (fn) {
      try { s += fn({ X: X, ax: ax, top: m.t, h: h, left: m.l, width: w, n: n, prof: prof, mode: mode }) || ''; } catch (err) { console.error(err); }
    });
    s += '<rect id="ch-sel" y="' + m.t + '" height="' + h + '" fill="#1565c0" fill-opacity="0.15" width="0"/>';
    s += '<line id="ch-x" y1="' + m.t + '" y2="' + (m.t + h) + '" stroke="#1565c0" visibility="hidden"/>';
    s += '<circle id="ch-dot" r="4" fill="#1565c0" stroke="#fff" visibility="hidden"/>';
    s += '</g>';
    if (chartZoom) {      // where the part shown lies in the whole line
      s += '<rect x="' + m.l + '" y="' + (m.t + h + 1) + '" width="' + w + '" height="3" fill="#ddd"/><rect x="' + (m.l + zf0 * w).toFixed(1) + '" y="' + (m.t + h + 1) +
        '" width="' + Math.max(2, (zf1 - zf0) * w).toFixed(1) + '" height="3" fill="#c2185b"/>';
    }
    s += '<rect id="ch-hit" x="' + m.l + '" y="' + m.t + '" width="' + w + '" height="' + h + '" fill="transparent"/>';
    s += '</svg><div class="tip" hidden></div>';
    chartEl.innerHTML = s;
    cg = { X: X, Y: Y, m: m, w: w, total: total, tm: tm, timed: timed, planEst: planEst, ax: ax, mode: mode, extra: extra };
    if (!n) return;                       // only other lines shown: no cursor or selection
    if (sel) showSelection();
    var hit = chartEl.querySelector('#ch-hit'), dragFrom = null;
    function idxAt(evt) {
      var r = chartEl.getBoundingClientRect(), x = evt.clientX - r.left;
      var dv = Math.max(0, Math.min(ax[n - 1], v0 + (x - m.l) / w * span));
      return Math.min(n - 1, Math.max(0, lowerBound(ax, dv)));
    }
    hit.addEventListener('mousemove', function (evt) {
      var i = idxAt(evt); hover(i);
      if (dragFrom !== null && !evt.buttons) dragFrom = null;     // button released somewhere we did not see
      if (dragFrom !== null && Math.abs(i - dragFrom) > 1) { sel = { a: Math.min(dragFrom, i), b: Math.max(dragFrom, i) }; showSelection(); }
    });
    hit.addEventListener('mouseleave', function () { hover(-1); });
    // zoom: mouse wheel around the cursor; pan: Shift+drag or middle button; double-click: whole line
    hit.addEventListener('wheel', function (evt) {
      evt.preventDefault();
      var r = chartEl.getBoundingClientRect(), fx = Math.max(0, Math.min(1, (evt.clientX - r.left - m.l) / w));
      var f0 = zf0, f1 = zf1, at = f0 + fx * (f1 - f0), k = evt.deltaY > 0 ? 1.3 : 1 / 1.3;
      var nw = Math.max(0.002, Math.min(1, (f1 - f0) * k));
      setChartZoom(at - fx * nw, at - fx * nw + nw);
    }, { passive: false });
    hit.addEventListener('dblclick', function () { setChartZoom(0, 1); });
    hit.addEventListener('mousedown', function (evt) {
      if (evt.button === 1 || (evt.button === 0 && evt.shiftKey)) {
        if (!chartZoom) return;
        evt.preventDefault();
        var x0 = evt.clientX, f00 = zf0, f10 = zf1;
        var mv = function (e2) { var df = -(e2.clientX - x0) / w * (f10 - f00); setChartZoom(f00 + df, f10 + df, true); };
        window.addEventListener('mousemove', mv);
        window.addEventListener('mouseup', function up() { window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up); });
        return;
      }
      if (evt.button !== 0) return;
      dragFrom = idxAt(evt); evt.preventDefault();
      // listen for the release of this drag only (wherever it happens)
      window.addEventListener('mouseup', function up(e2) {
        window.removeEventListener('mouseup', up);
        if (dragFrom === null) return;
        var i = idxAt(e2);
        if (Math.abs(i - dragFrom) <= 1) { clearSelection(); map.panTo(prof.p[i]); }
        dragFrom = null;
      });
    });
    // touch: tap / drag to inspect
    hit.addEventListener('touchmove', function (evt) { var t = evt.touches[0]; hover(idxAt(t)); evt.preventDefault(); }, { passive: false });
    hit.addEventListener('touchstart', function (evt) { var t = evt.touches[0]; hover(idxAt(t)); }, { passive: true });
  }
  // ---- comparing lines: by effort (default), by location, or by distance ----
  /** Effort km (Leistungskilometer) along a profile, in metres: distance + 10 m per metre of ascent
      + 6.7 m per metre of steep descent (steeper than 20 %). Ascent counts with a 3 m hysteresis. */
  function effortArray(P) {
    if (P._eff && P._eff.n === P.d.length) return P._eff.v;
    var d = P.d, e = P.e, n = d.length, out = new Array(n), ref = e[0], up = 0, dn = 0;
    out[0] = 0;
    for (var i = 1; i < n; i++) {
      var v = e[i];
      if (v - ref >= 3) { up += v - ref; ref = v; }
      else if (ref - v >= 3) {
        var j = Math.max(0, i - 5), g = (e[j] - v) / ((d[i] - d[j]) || 1);
        if (g > 0.2) dn += ref - v;
        ref = v;
      }
      out[i] = d[i] + up * 10 + dn * (1000 / 150);
    }
    P._eff = { n: n, v: out };
    return out;
  }
  /** Position of each overlay sample along the active line (metres), matched by location within 40 m; NaN where it is off the line. */
  function locationArray(o) {
    var key = prof.d.length + ':' + prof.d[prof.d.length - 1];
    if (o.src._loc && o.src._loc.key === key) return o.src._loc.v;
    var A = prof.p, n = A.length, out = new Array(o.p.length), cos = Math.cos(A[0][0] * RAD), TOL2 = 40 * 40;
    // coarse grid over the active samples for speed
    var cell = 0.0005, grid = {};
    A.forEach(function (q, k) { var gk = Math.floor(q[0] / cell) + ',' + Math.floor(q[1] / cell); (grid[gk] = grid[gk] || []).push(k); });
    for (var j = 0; j < o.p.length; j++) {
      var q = o.p[j], gi = Math.floor(q[0] / cell), gj = Math.floor(q[1] / cell), best = -1, bd = TOL2;
      for (var a = -1; a <= 1; a++) for (var b = -1; b <= 1; b++) {
        var c = grid[(gi + a) + ',' + (gj + b)]; if (!c) continue;
        for (var t = 0; t < c.length; t++) {
          var k = c[t], dy = (A[k][0] - q[0]) * 111320, dx = (A[k][1] - q[1]) * 111320 * cos, dd = dx * dx + dy * dy;
          if (dd < bd) { bd = dd; best = k; }
        }
      }
      out[j] = best >= 0 ? prof.d[best] : NaN;
    }
    o.src._loc = { key: key, v: out };
    return out;
  }
  /** SVG path through (xs, ys), broken where x is missing or jumps (a detour, or a track that leaves the line). */
  function gappedPath(xs, ys, X, Y, maxJump, stepI) {
    var out = '', pen = false, last = null;
    for (var q = 0; q < xs.length; q += stepI || 1) {
      var x = xs[q], y = ys[q];
      if (!isFinite(x) || !isFinite(y) || (last !== null && Math.abs(x - last) > maxJump)) { pen = false; if (!isFinite(x)) { last = null; continue; } }
      out += (pen ? 'L' : 'M') + X(x).toFixed(1) + ',' + Y(y).toFixed(1);
      pen = true; last = x;
    }
    return out;
  }
  function cmpMode() { return saved.cmpMode || 'effort'; }

  /** Cumulative estimated hours at each sample of the active profile (evaluated every ~100 m, interpolated). */
  function estimateCurve() {
    var key = prof ? prof.d.length + ':' + prof.d[prof.d.length - 1] + ':' + prof.e[prof.e.length >> 1] + ':' + JSON.stringify(timeCfg) : '';
    if (estimateCurve.cache && estimateCurve.cache.key === key && estimateCurve.cache.prof === prof) return estimateCurve.cache.v;
    var n = prof.d.length, est = new Array(n), stepI = Math.max(1, Math.round(100 / STEP)), prevI = 0, prevT = 0;
    est[0] = 0;
    for (var i = stepI; i < n + stepI; i += stepI) {
      var j = Math.min(i, n - 1), tj = walkTime(0, j);
      for (var k = prevI + 1; k <= j; k++) est[k] = prevT + (tj - prevT) * (k - prevI) / (j - prevI);
      prevI = j; prevT = tj;
      if (j === n - 1) break;
    }
    // long stops (lunch): put halfway through the walking time
    var ls = longStops();
    if (ls) { var half = est[n - 1] / 2; for (var k2 = 0; k2 < n; k2++) if (est[k2] > half) est[k2] += ls; }
    estimateCurve.cache = { key: key, v: est, prof: prof };
    return est;
  }
  /** Hours since the start at each sample of profile P, for a track with timestamps (null if they do not match). */
  function walkedHours(trackPts, times, P) {
    if (!times || times.length !== trackPts.length || trackPts.length < 2 || !P || !P.vi) return null;
    var t = times.map(function (x) { return new Date(x).getTime(); });
    if (t.some(isNaN)) return null;
    var cd = [0], i;
    for (i = 1; i < trackPts.length; i++) cd.push(cd[i - 1] + dist(trackPts[i - 1], trackPts[i]));
    var out = new Array(P.d.length);
    for (i = 0; i < P.d.length; i++) {
      var v = Math.min(P.vi[i], trackPts.length - 2), seg = cd[v + 1] - cd[v], f = seg ? Math.max(0, Math.min(1, (P.d[i] - cd[v]) / seg)) : 0;
      out[i] = (t[v] + (t[v + 1] - t[v]) * f - t[0]) / 3600000;
    }
    return out;
  }
  /** For a recorded line being edited: hours since the start at each profile sample (walked, from the timestamps)
      and the estimate for the same distance; plus the stops. Null if the line has no matching timestamps. */
  function walkedTimes() {
    var al = typeof activeLine === 'function' ? activeLine() : null;
    if (!al || !al.times || al.times.length !== pts.length || !prof || pts.length < 2) return null;
    var key = pts.length + ':' + pts[0] + ':' + pts[pts.length - 1] + ':' + prof.d.length + ':' + JSON.stringify(timeCfg);
    if (walkedTimes.cache && walkedTimes.cache.key === key && walkedTimes.cache.prof === prof) return walkedTimes.cache.v;
    var t = al.times.map(function (x) { return new Date(x).getTime(); });
    if (t.some(isNaN)) return null;
    var cd = [0];
    for (var i = 1; i < pts.length; i++) cd.push(cd[i - 1] + dist(pts[i - 1], pts[i]));
    var n = prof.d.length, walked = new Array(n), est = new Array(n);
    for (i = 0; i < n; i++) {
      var v = Math.min(prof.vi[i], pts.length - 2), seg = cd[v + 1] - cd[v], f = seg ? Math.max(0, Math.min(1, (prof.d[i] - cd[v]) / seg)) : 0;
      walked[i] = (t[v] + (t[v + 1] - t[v]) * f - t[0]) / 3600000;
    }
    est = estimateCurve();
    // stops: staying within ~25 m of one spot for 2 minutes or more (same rule as the calibration)
    var merged = [];
    for (var a = 0; a < pts.length - 1; ) {
      var b = a;
      while (b + 1 < pts.length && dist(pts[a], pts[b + 1]) <= 25) b++;
      if (b > a && (t[b] - t[a]) / 60000 >= 2) {
        var i0 = lowerBound(prof.d, cd[a]), i1 = lowerBound(prof.d, cd[b]);
        merged.push({ i0: i0, i1: Math.max(i0, i1), min: (t[b] - t[a]) / 60000 });
        a = b;
      } else a++;
    }
    var v2 = { walked: walked, est: est, stops: merged, t0: t[0] };
    walkedTimes.cache = { key: key, v: v2, prof: prof };
    return v2;
  }
  function lowerBound(arr, v) { var lo = 0, hi = arr.length - 1; while (lo < hi) { var mid = (lo + hi) >> 1; if (arr[mid] < v) lo = mid + 1; else hi = mid; } return lo; }

  function hover(i) {
    var xl = chartEl.querySelector('#ch-x'), dot = chartEl.querySelector('#ch-dot'), tip = chartEl.querySelector('.tip');
    if (i < 0 || !prof || !cg) {
      if (xl) { xl.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); tip.hidden = true; }
      if (hoverMarker) { map.removeLayer(hoverMarker); hoverMarker = null; }
      return;
    }
    var x = cg.X(cg.ax[i]), y = cg.Y(prof.e[i]);
    xl.setAttribute('x1', x); xl.setAttribute('x2', x); xl.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', x); dot.setAttribute('cy', y); dot.setAttribute('visibility', 'visible');
    var j0 = Math.max(0, i - 3), j1 = Math.min(prof.d.length - 1, i + 2);
    var g = (prof.e[j1] - prof.e[j0]) / ((prof.d[j1] - prof.d[j0]) || 1) * 100;
    tip.textContent = fmtKm(prof.d[i]) + ' · ' + Math.round(prof.e[i]) + ' m · ' + (g >= 0 ? '+' : '') + Math.round(g) + '%' +
      (cg.tm ? ' · walked ' + fmtTime(cg.tm.walked[i]) + ' (' + new Date(cg.tm.t0 + cg.tm.walked[i] * 3600000).toTimeString().slice(0, 5) + ') · est. ' + fmtTime(cg.tm.est[i]) : '') +
      (cg.planEst ? ' · est. ' + fmtTime(cg.planEst[i]) : '') +
      (function () {        // planned line: estimated time and clock time there, and sun or shade at that moment
        if (cg.tm || !Planner.clockAt) return '';
        var est = Planner.estimate(); if (!est || !isFinite(est[i])) return '';
        var ss = Planner.sunState && Planner.sunState(), sc = ss && ss.prof === prof && ss.cats ? ss.cats[i] : '';
        return (cg.planEst ? '' : ' · ~' + fmtTime(est[i])) + ' at ' + (Planner.clockAtIndex ? Planner.clockAtIndex(i) : Planner.clockAt(est[i])) +
          ({ sun: ' ☀', low: ' ☀ low', trees: ' 🌳 tree shade', shade: ' ⛰ shade', dusk: ' twilight', night: ' 🌙 dark' }[sc] || '');
      })() +
      (cg.mode === 'effort' ? ' · ' + (cg.ax[i] / 1000).toFixed(1) + ' effort km' : '') +
      (cg.timed || []).map(function (o) {
        // the overlay sample nearest to this point on the current axis (by location: within ~30 m)
        var xv = cg.ax[i], best = -1, bd = cg.mode === 'location' ? 30 : Infinity;
        for (var j = 0; j < o.x.length; j++) { var dd = Math.abs(o.x[j] - xv); if (isFinite(dd) && dd < bd && isFinite(o.tw[j])) { bd = dd; best = j; } }
        if (best < 0 || (cg.mode !== 'location' && xv > o.x[o.x.length - 1])) return '';
        return ' · ' + o.name + ' ' + fmtTime(o.tw[best]);
      }).join('');
    tip.hidden = false;
    var tw = tip.offsetWidth; tip.style.left = Math.min(chartEl.clientWidth - tw - 4, Math.max(4, x + 8)) + 'px';
    if (!hoverMarker) hoverMarker = L.marker(prof.p[i], { icon: icon('hover-dot', 14), interactive: false, keyboard: false }).addTo(map);
    else hoverMarker.setLatLng(prof.p[i]);
  }

  // hovering the line on the map moves the chart cursor
  line.on('mousemove', function (e) {
    if (!prof) return;
    var best = -1, bd = Infinity, p = e.latlng;
    var cosl = Math.cos(p.lat * RAD);
    for (var i = 0; i < prof.p.length; i++) {
      var dy = prof.p[i][0] - p.lat, dx = (prof.p[i][1] - p.lng) * cosl, dd = dx * dx + dy * dy;
      if (dd < bd) { bd = dd; best = i; }
    }
    hover(best);
  });
  line.on('mouseout', function () { hover(-1); });

  // ---- selection on the chart: stats + straighten / re-route the section ----
  function showSelection() {
    var r = chartEl.querySelector('#ch-sel');
    if (!sel || !prof || !cg) { if (r) r.setAttribute('width', 0); return; }
    var xa = cg.X(cg.ax[sel.a]), xb = cg.X(cg.ax[sel.b]);
    if (r) { r.setAttribute('x', xa); r.setAttribute('width', xb - xa); }
    selLine.setLatLngs(prof.p.slice(sel.a, sel.b + 1));
    var s = sectionStats(sel.a, sel.b);
    $('pp-sel').innerHTML = 'Selection: <b>' + fmtKm(s.len) + '</b> ↑' + Math.round(s.up) + ' m ↓' + Math.round(s.down) + ' m, avg ' +
      (s.avg >= 0 ? '+' : '') + s.avg.toFixed(1) + '%, ~' + fmtTime(s.time) +
      ' <button id="sel-straight" title="Replace this section with a straight line">Straighten</button>' +
      ' <button id="sel-route" title="Replace this section with a routed path">Re-route</button>' +
      ' <button id="sel-zoom" title="Zoom the profile to this section (mouse wheel zooms too; double-click shows the whole line)">🔍</button>' +
      ' ' + terrainSelectHtml('sel-terrain') +
      ' <button id="sel-clear">&#x2715;</button>';
    $('sel-terrain').onchange = function () { if (this.value) markSelection(this.value === '-' ? '' : this.value); };
    $('sel-straight').onclick = function () { replaceSelection(false); };
    $('sel-zoom').onclick = zoomToSelection;
    $('sel-route').onclick = function () { replaceSelection(true); };
    $('sel-clear').onclick = function () { clearSelection(); };
  }
  function terrainSelectHtml(id) {
    return '<select id="' + id + '" title="Mark this stretch as rough or bundu bashing: it then takes that many times as long in the time estimate (factors under Time estimate)">' +
      '<option value="">Terrain…</option><option value="-">Normal path</option>' +
      '<option value="r">Rough ×' + timeCfg.rough + '</option><option value="b">Bundu bashing ×' + timeCfg.bundu + '</option></select>';
  }
  /** Mark the stretches s0..s1 (pts[s][2]) with terrain k. */
  function markSegments(np, s0, s1, k) { for (var j = Math.max(0, s0); j <= s1 && j < np.length - 1; j++) np[j] = withTerrain(np[j], k); }
  function activeIsRecorded() { var al = activeLine(); return !!(al && al.times && al.times.length === pts.length); }
  /** Mark the stretch selected on the profile. On planned lines its ends become points, so exactly that stretch is marked;
      recorded tracks keep their points (they carry timestamps) and are marked point to point. */
  function markSelection(k) {
    if (!sel || !prof) return;
    var A = prof.p[sel.a], B = prof.p[sel.b], ia = prof.vi[sel.a], ib = prof.vi[sel.b], np = pts.slice(), s0 = ia, s1 = ib;
    snapshot();
    if (!activeIsRecorded()) {
      if (np[ib + 1] && dist(np[ib + 1], B) > 2 && dist(np[ib], B) > 2) np.splice(ib + 1, 0, withTerrain(B, np[ib][2]));
      else if (dist(np[ib], B) <= 2) s1 = ib - 1;
      if (dist(np[ia], A) > 2 && dist(np[ia + 1], A) > 2) { np.splice(ia + 1, 0, withTerrain(A, np[ia][2])); s0 = ia + 1; s1++; }
      else if (dist(np[ia + 1], A) <= 2) s0 = ia + 1;
    }
    markSegments(np, s0, s1, k);
    pts = np; changed();
    toast(k ? TERRAIN[k] + ' marked: that stretch now counts ×' + terrainFactor(k) + ' in the time estimate.' : 'Marked as normal path.', 4000);
  }
  function clearSelection(silent) {
    sel = null; selLine.setLatLngs([]); $('pp-sel').innerHTML = '';
    if (!silent) showSelection();
  }
  function replaceSelection(route) {
    if (!sel || !prof) return;
    var A = prof.p[sel.a], B = prof.p[sel.b];
    var ia = prof.vi[sel.a] + 1, ib = prof.vi[sel.b];        // vertices strictly inside the section are replaced
    var go = function (middle) {
      snapshot();
      var before = pts.slice(0, ia), after = pts.slice(ib + 1);
      var head = dist(before[before.length - 1] || A, A) > 0.5 ? [A] : [];
      var tail = after.length && dist(after[0], B) > 0.5 ? [B] : [];
      pts = before.concat(head, middle, tail, after);
      changed();
    };
    if (!route) { go([]); return; }
    toast('Routing…', 15000);
    brouter(A, B).then(function (c) {
      if (c.warning) toast(c.warning, 8000); else $('toast').hidden = true;
      go(c.slice(0, -1).filter(function (q) { return dist(q, A) > 0.5; }));
    })
      .catch(function (err) { toast('No route found: ' + err.message, 6000); });
  }

  // ---- profile panel ----
  $('pp-toggle').onclick = function () {
    var c = $('profile-panel').classList.toggle('collapsed');
    $('pp-toggle').innerHTML = c ? '&#x25B4;' : '&#x25BE;';
    saved.ppOpen = !c; persist();
    setTimeout(function () { map.invalidateSize(); drawChart(); }, 30);
  };
  if (saved.ppOpen !== false) { $('profile-panel').classList.remove('collapsed'); $('pp-toggle').innerHTML = '&#x25BE;'; }
  // drag the top edge of the profile panel to make it taller or shorter
  var PP_MIN = 120;
  function ppMax() { return Math.max(PP_MIN, Math.round(window.innerHeight * 0.6)); }
  function setPpHeight(h) {
    h = Math.max(PP_MIN, Math.min(ppMax(), Math.round(h)));
    $('profile-panel').style.setProperty('--pp-h', h + 'px');
    return h;
  }
  if (saved.ppHeight) setPpHeight(saved.ppHeight);
  (function () {
    var grip = $('pp-resize'), startY = 0, startH = 0, dragging = false;
    function move(y) { setPpHeight(startH + (startY - y)); map.invalidateSize({ pan: false }); }
    function end() {
      if (!dragging) return; dragging = false; document.body.classList.remove('resizing');
      saved.ppHeight = $('profile-panel').getBoundingClientRect().height; persist(); map.invalidateSize();
    }
    grip.addEventListener('mousedown', function (e) {
      if ($('profile-panel').classList.contains('collapsed')) return;
      e.preventDefault(); dragging = true; startY = e.clientY; startH = $('profile-panel').getBoundingClientRect().height;
      document.body.classList.add('resizing');
      function mm(ev) { if (!ev.buttons) { up(); return; } move(ev.clientY); }
      function up() { window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', up); end(); }
      window.addEventListener('mousemove', mm); window.addEventListener('mouseup', up);
    });
    grip.addEventListener('touchstart', function (e) {
      if ($('profile-panel').classList.contains('collapsed')) return;
      dragging = true; startY = e.touches[0].clientY; startH = $('profile-panel').getBoundingClientRect().height;
      function tm(ev) { move(ev.touches[0].clientY); ev.preventDefault(); }
      function te() { window.removeEventListener('touchmove', tm); window.removeEventListener('touchend', te); end(); }
      window.addEventListener('touchmove', tm, { passive: false }); window.addEventListener('touchend', te);
    }, { passive: true });
    grip.addEventListener('dblclick', function () { saved.ppHeight = setPpHeight(210); persist(); map.invalidateSize(); });
    window.addEventListener('resize', function () { if (saved.ppHeight) setPpHeight(saved.ppHeight); });
  })();
  var lastW = 0, lastH = 0;
  new ResizeObserver(function () {
    if (chartEl.clientWidth === lastW && chartEl.clientHeight === lastH) return;
    lastW = chartEl.clientWidth; lastH = chartEl.clientHeight;
    clearTimeout(drawChart._t); drawChart._t = setTimeout(drawChart, 80);
  }).observe(chartEl);

  // ======================================================================
  //  Cursor readout: coordinates + elevation
  // ======================================================================
  var Readout = L.Control.extend({
    options: { position: 'bottomleft' },
    onAdd: function () { var d = $('readout'); L.DomEvent.disableClickPropagation(d); return d; }
  });
  new Readout().addTo(map);
  var readTimer;
  map.on('mousemove', function (e) {
    var lat = e.latlng.lat, lng = e.latlng.lng;
    var show = function () {
      var el = elevSync(lat, lng);
      $('readout').textContent = lat.toFixed(5) + ', ' + lng.toFixed(5) + '  (' + dms(lat, 'N', 'S') + ' ' + dms(lng, 'E', 'W') + ')' +
        (isNaN(el) ? '' : '  ·  ' + Math.round(el) + ' m');
    };
    show();
    clearTimeout(readTimer);
    readTimer = setTimeout(function () { loadDem([[lat, lng]]).then(show); }, 120);
  });

  // ======================================================================
  //  Imagery capture dates (Esri metadata + Bing tile headers)
  // ======================================================================
  var datesMode = false;
  function setDatesMode(on) {
    datesMode = on;
    $('map').classList.toggle('mode-dates', on);
    $('dates-tool').classList.toggle('active', on);
    if (on) toast('Click the map to check imagery dates there. Esc to cancel.', 4000);
  }
  $('dates-tool').onclick = function () { setDatesMode(!datesMode); };
  function fmtYmd(s) { s = String(s); return s.length === 8 ? s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6) : s; }
  function esriDates(metaUrl, latlng) {
    var b = map.getBounds(), sz = map.getSize();
    var q = '/identify?f=json&geometryType=esriGeometryPoint&sr=4326&layers=all&tolerance=0&returnGeometry=false' +
      '&geometry=' + latlng.lng + ',' + latlng.lat +
      '&mapExtent=' + [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].join(',') + '&imageDisplay=' + sz.x + ',' + sz.y + ',96';
    return fetch(metaUrl + q).then(function (r) { return r.json(); }).then(function (j) {
      var seen = {}, out = [];
      (j.results || []).forEach(function (r) {
        var a = r.attributes, k = a.NICE_NAME + a.SRC_DATE;
        if (seen[k]) return; seen[k] = 1;
        out.push({ res: parseFloat(a.SRC_RES), txt: (/^\d{8}$/.test(a.SRC_DATE) ? fmtYmd(a.SRC_DATE) : 'date unknown') + ' &ndash; ' + escapeXml(a.NICE_NAME || a.SRC_DESC) + ' (' + a.SRC_RES + ' m)' });
      });
      out.sort(function (x, y) { return x.res - y.res; });
      return out.length ? out.map(function (o) { return o.txt; }).join('<br>') : 'no data';
    }).catch(function () { return 'unavailable'; });
  }
  function bingDates(latlng) {
    var z = 17, n = Math.pow(2, z), s = Math.sin(latlng.lat * RAD);
    var x = Math.floor((latlng.lng + 180) / 360 * n), y = Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n);
    var url = baseMaps['Bing Aerial'].getTileUrl({ x: x, y: y, z: z });
    return fetch(url).then(function (r) {
      var range = r.headers.get('X-VE-TILEMETA-CaptureDatesRange');
      return range ? range.replace('-', ' &ndash; ') : 'no data';
    }).catch(function () { return 'unavailable'; });
  }
  function imageryDates(latlng) {
    setDatesMode(false);
    var pop = L.popup({ maxWidth: 360 }).setLatLng(latlng).setContent('Checking imagery dates&hellip;').openOn(map);
    // the newest Wayback release is the imagery currently served as "Esri World Imagery"
    var latest = waybackReleases[0], wb = currentWayback();
    if (wb && latest && wb.id === latest.id) wb = null;
    Promise.all([
      latest ? esriDates(latest.meta, latlng) : Promise.resolve('unavailable'),
      wb ? esriDates(wb.meta, latlng) : Promise.resolve(''),
      bingDates(latlng)
    ]).then(function (r) {
      var inCoct = COCT_BOUNDS.contains(latlng);
      pop.setContent('<b>Esri World Imagery (latest)</b><br>' + r[0] +
        (wb ? '<br><br><b>Esri Wayback ' + wb.date + '</b><br>' + r[1] : '') +
        '<br><br><b>Bing Aerial</b><br>' + r[2] +
        '<br><br><b>City of Cape Town</b><br>' + (inCoct ? 'Covered; pick the year in the panel (latest: 2026 Jan).' : 'Not covered here.') +
        '<br><br><span class="hint">Google does not publish capture dates.</span>');
    });
  }

  // ======================================================================
  //  Import / export
  // ======================================================================
  function fitTo(p) { if (p.length) map.fitBounds(L.latLngBounds(p), { padding: [30, 30] }); }

  /** Height at distance d along the active line: from the profile (LiDAR-refined where available), else the DEM. */
  function profileElevationAt(d, p) {
    if (prof && prof.d.length && Math.abs(prof.d[prof.d.length - 1] - totalLength(pts)) < 1) {
      var j = lowerBound(prof.d, d);
      if (j <= 0) return prof.e[0];
      if (j >= prof.d.length) return prof.e[prof.e.length - 1];
      var d0 = prof.d[j - 1], d1 = prof.d[j];
      return prof.e[j - 1] + (prof.e[j] - prof.e[j - 1]) * ((d - d0) / ((d1 - d0) || 1));
    }
    return elevSync(p[0], p[1]);
  }
  function totalLength(t) { var s2 = 0; for (var i = 1; i < t.length; i++) s2 += dist(t[i - 1], t[i]); return s2; }
  function download(name, text, type) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: type }));
    a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }
  function exportLine(ln) {
    var isActive = ln.id === activeId, track = isActive ? pts : ln.pts;
    if (track.length < 2) { toast('Nothing to export yet.'); return; }
    loadDem(track).then(function () {
      var name = (isActive ? $('plan-name').value : ln.name) || 'Route';
      var x = '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="akkedis.github.io planner" xmlns="http://www.topografix.com/GPX/1/1">\n' +
        '<metadata><name>' + escapeXml(name) + '</name><time>' + new Date().toISOString() + '</time></metadata>\n';
      (ln.wpts || []).forEach(function (w) {
        var we = elevSync(w.lat, w.lng);
        x += '<wpt lat="' + w.lat.toFixed(7) + '" lon="' + w.lng.toFixed(7) + '">' + (isNaN(we) ? '' : '<ele>' + we.toFixed(1) + '</ele>') + '<name>' + escapeXml(w.name || '') + '</name>' +
          (w.note ? '<desc>' + escapeXml(w.note) + '</desc>' : '') + '<sym>' + ({ camp: 'Campground', water: 'Drinking Water', hut: 'Lodge', summit: 'Summit', danger: 'Danger Area', parking: 'Parking Area', view: 'Scenic Area' }[w.type] || 'Flag, Blue') + '</sym>' +
          '<type>' + escapeXml(w.type || 'note') + '</type></wpt>\n';
      });
      x += '<trk><name>' + escapeXml(name) + '</name><trkseg>\n';
      var cum = 0, times = ln.times && ln.times.length === track.length ? ln.times : null;
      track.forEach(function (p, i) {
        if (i) cum += dist(track[i - 1], p);
        var e = isActive ? profileElevationAt(cum, p) : elevSync(p[0], p[1]);
        x += '<trkpt lat="' + p[0].toFixed(7) + '" lon="' + p[1].toFixed(7) + '">' + (isNaN(e) ? '' : '<ele>' + e.toFixed(1) + '</ele>') +
          (times && times[i] ? '<time>' + new Date(times[i]).toISOString() + '</time>' : '') + '</trkpt>\n';
      });
      x += '</trkseg></trk>\n</gpx>\n';
      download(name.replace(/[^\w\- .]+/g, '_') + '.gpx', x, 'application/gpx+xml');
    });
  }
  $('export').onclick = function () { var al = activeLine(); if (al) exportLine(al); };

  // ======================================================================
  //  Lines: several routes and tracks, like layers. One is edited at a time.
  // ======================================================================
  var LINE_COLORS = ['#1565c0', '#2e7d32', '#ef6c00', '#6a1b9a', '#00838f', '#c62828', '#5d4037', '#f9a825', '#0277bd', '#7cb342'];
  var lines = [], activeId = saved.activeId || null, linesLoaded = false;
  var otherWidth = saved.otherWidth || 3;
  function lineById(id) { for (var i = 0; i < lines.length; i++) if (lines[i].id === id) return lines[i]; return null; }
  function activeLine() { return lineById(activeId); }
  function activeHidden() { var al = typeof lines !== 'undefined' && lines ? activeLine() : null; return !!(al && !al.visible); }
  /** The line being edited is drawn in its own colour (thicker, white edge, with handles); it can be hidden too. */
  function applyActiveStyle() {
    var al = activeLine(), col = al ? al.color : '#c2185b', hidden = activeHidden();
    line.setStyle({ color: col }); pendingLine.setStyle({ color: col });
    map.getContainer().style.setProperty('--line-color', col);
    [casing, line].forEach(function (lay) { if (hidden) map.removeLayer(lay); else if (!map.hasLayer(lay)) lay.addTo(map); });
    if (hidden) clearSelection(true);
    renderHandles();
  }
  function nextColor() {
    var used = lines.map(function (l) { return l.color; });
    for (var i = 0; i < LINE_COLORS.length; i++) if (used.indexOf(LINE_COLORS[i]) < 0) return LINE_COLORS[i];
    return LINE_COLORS[lines.length % LINE_COLORS.length];
  }
  function makeLine(name, p, times) {
    return { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: name || 'Route', pts: p || [], times: times || null,
             color: nextColor(), visible: true, inProfile: false, wpts: [] };
  }

  // ---- storage (IndexedDB: recorded tracks can be large) ----
  var linesDb = new Promise(function (resolve, reject) {
    var req = indexedDB.open('planner-lines', 1);
    req.onupgradeneeded = function () { req.result.createObjectStore('lines', { keyPath: 'id' }); };
    req.onsuccess = function () { resolve(req.result); };
    req.onerror = function () { reject(req.error); };
  });
  var linesSaveTimer;
  function flushLinesSave() { scheduleLinesSave(0); }
  window.addEventListener('pagehide', function () { if (linesSaveTimer) flushLinesSave(); });
  function scheduleLinesSave(delay) {
    if (!linesLoaded) return;
    clearTimeout(linesSaveTimer);
    // delay 0 (renames, show/hide, leaving the page): start the save straight away
    var run = function () {
      linesSaveTimer = null;
      linesDb.then(function (db) {
        var t = db.transaction('lines', 'readwrite'), st = t.objectStore('lines');
        st.clear();
        lines.forEach(function (l, i) {
          st.put({ id: l.id, name: l.name, pts: l.id === activeId ? pts : l.pts, times: l.times, color: l.color,
                   visible: l.visible, inProfile: l.inProfile, order: i, wpts: l.wpts || [] });
        });
      }).catch(function () { /* private mode: lines live for this visit only */ });
    };
    if (delay === 0) run(); else linesSaveTimer = setTimeout(run, delay === undefined ? 400 : delay);
  }

  // ---- map display of the lines that are not being edited ----
  function showLine(l) {
    if (l.id === activeId || !l.visible || l.pts.length < 2) { if (l.layer) { map.removeLayer(l.layer); l.layer = null; } return; }
    if (!l.layer) {
      l.layer = L.polyline(l.pts, { color: l.color, weight: otherWidth, opacity: 0.9 });
      l.layer.bindTooltip('', { sticky: true });
      l.layer.on('click', function (e) {
        if (mode !== 'off' || Planner.clickHandler) return;   // in Route/Straight mode the click extends the active line
        L.DomEvent.stop(e);
        var div = L.DomUtil.create('div', 'popup-actions');
        div.innerHTML = '<div><b></b></div>'; div.querySelector('b').textContent = l.name;
        var b = L.DomUtil.create('button', '', div); b.textContent = 'Edit this line';
        b.onclick = function () { map.closePopup(); activate(l.id); };
        L.popup().setLatLng(e.latlng).setContent(div).openOn(map);
      });
      l.layer.addTo(map);
    }
    l.layer.setLatLngs(l.pts);
    l.layer.setStyle({ color: l.color, weight: otherWidth });
    l.layer.setTooltipContent(escapeXml(l.name));
  }
  function showAllLines() { lines.forEach(showLine); }

  // ---- switching which line is edited ----
  function activate(id) {
    chartZoom = null; updateZoomButtons();
    var next = lineById(id);
    if (!next || id === activeId) return;
    var cur = activeLine();
    if (cur) { cur.pts = pts; cur.name = $('plan-name').value || cur.name; cur.undo = undoStack; cur.redo = redoStack; }
    activeId = id;
    pts = next.pts.slice(); undoStack = next.undo || []; redoStack = next.redo || [];
    $('plan-name').value = next.name;
    showAllLines();
    applyActiveStyle();
    changed();
    renderLines();
    if (pts.length > 1 && !map.getBounds().intersects(L.latLngBounds(pts))) fitTo(pts);
  }
  function addLines(newOnes, makeActiveIfEmpty) {
    newOnes.forEach(function (nl) {
      var al = activeLine();
      if (makeActiveIfEmpty && al && pts.length < 2) {   // the line being edited is empty: put it there
        al.name = nl.name; al.times = nl.times; al.wpts = nl.wpts || []; pts = nl.pts.slice(); undoStack = []; redoStack = [];
        $('plan-name').value = nl.name; changed();
        makeActiveIfEmpty = false;
        return;
      }
      var l = makeLine(nl.name, nl.pts, nl.times);
      if (nl.wpts) l.wpts = nl.wpts;
      lines.push(l); showLine(l);
    });
    renderLines(); scheduleLinesSave();
  }

  // ---- statistics and profiles of the other lines (DEM heights, same method as the active line) ----
  function lineKey(l) { var t = l.pts; return t.length + ':' + (t[0] || '') + ':' + (t[t.length - 1] || ''); }
  function lineProfile(l) {
    if (l.prof && l.prof.key === lineKey(l)) return Promise.resolve(l.prof);
    if (l.pts.length < 2) return Promise.resolve(null);
    var r = resample(l.pts);
    return loadDem(r.p).then(function () {
      r.e = r.p.map(function (q) { return elevSync(q[0], q[1]); });
      for (var i = 0; i < r.e.length; i++) if (isNaN(r.e[i])) r.e[i] = i ? r.e[i - 1] : 0;
      var c = climb(r.e, 0, r.e.length - 1), lo = Math.min.apply(null, r.e), hi = Math.max.apply(null, r.e);
      r.key = lineKey(l);
      r.stats = { len: r.d[r.d.length - 1], up: c.up, down: c.down, min: lo, max: hi };
      l.prof = r;
      return r;
    });
  }
  function profileOverlays() {
    return lines.filter(function (l) { return l.id !== activeId && l.visible && l.inProfile && l.prof && l.prof.key === lineKey(l); })
                .map(function (l) {
                  // recorded tracks: their walked time too (cached with the profile)
                  if (l.prof.walked === undefined) l.prof.walked = walkedHours(l.pts, l.times, l.prof);
                  return { d: l.prof.d, e: l.prof.e, p: l.prof.p, src: l.prof, color: l.color, name: l.name, walked: l.prof.walked };
                });
  }
  function renderOverlayLegend(extra) {
    var el = $('pp-lines'); if (!el) return;
    el.innerHTML = '';
    extra.forEach(function (o) {
      var sp = document.createElement('span'); sp.className = 'pp-chip';
      sp.innerHTML = '<i></i>'; sp.querySelector('i').style.background = o.color;
      sp.appendChild(document.createTextNode(o.name + (o.walked ? ' (\u00b7\u00b7 time)' : ''))); el.appendChild(sp);
    });
  }
  function fmtDuration(ms) { var m2 = Math.round(ms / 60000); return Math.floor(m2 / 60) + 'h' + ('0' + m2 % 60).slice(-2); }
  function lineStatsText(l) {
    var st = l.id === activeId ? (prof ? sectionStats(0, prof.d.length - 1) : null) : (l.prof && l.prof.key === lineKey(l) ? l.prof.stats : null);
    if (l.pts.length < 2) return 'Empty';
    var t = st ? fmtKm(st.len) + ' · ↑' + Math.round(st.up) + ' m ↓' + Math.round(st.down) + ' m' : fmtKm(totalLength(l.id === activeId ? pts : l.pts));
    var cur = l.id === activeId ? pts : l.pts;
    // timestamps only describe the line while it still has the recorded points (an undo brings them back)
    if (l.times && l.times.length === cur.length && l.times.length > 1 && l.times[0] && l.times[l.times.length - 1]) {
      var t0 = new Date(l.times[0]), t1 = new Date(l.times[l.times.length - 1]);
      t += ' · ' + t0.toLocaleDateString() + ', ' + fmtDuration(t1 - t0);
    }
    return t;
  }

  /** Names for the list that tell lines apart: a long start shared with other lines is folded into "…",
      and lines whose names are still the same get their recording date and time (or a number). */
  function listNames() {
    var out = {}, names = lines.map(function (l) { return l.name || ''; });
    lines.forEach(function (l, i) {
      var nm = names[i], best = 0;
      names.forEach(function (o, j) {
        if (j === i) return;
        var k = 0; while (k < nm.length && k < o.length && nm.charAt(k) === o.charAt(k)) k++;
        if (k > best) best = k;
      });
      // cut the shared start at a word boundary, keep it only if it is long and leaves something to read
      // prefer a strong separator (" - ", "_", ":", ",", "|"), else the last space
      var head = best >= nm.length ? '' : nm.slice(0, best), cut = -1, m, re = /\s[-–|]\s|[_:,|]\s*/g;
      while ((m = re.exec(head))) cut = m.index;
      if (cut < 0) cut = head.search(/\s+\S*$/);
      var pre = '', main = nm;
      if (best >= 12 && cut > 8) { pre = nm.slice(0, cut).replace(/[\s\-_–·,.:]+$/, ''); main = nm.slice(cut).replace(/^[\s\-_–·,.:]+/, ''); }
      out[l.id] = { pre: pre, main: main || nm };
    });
    // still the same? add the recording's start time, else a number
    var seen = {};
    lines.forEach(function (l) { var k = out[l.id].main; (seen[k] = seen[k] || []).push(l); });
    Object.keys(seen).forEach(function (k) {
      if (seen[k].length < 2) return;
      seen[k].forEach(function (l, n) {
        var t = l.times && l.times[0] ? new Date(l.times[0]) : null;
        out[l.id].extra = t && !isNaN(t) ? t.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ' ' + t.toTimeString().slice(0, 5) : '#' + (n + 1);
      });
    });
    return out;
  }

  // ---- the list in the sidebar ----
  var dragId = null;
  function renderLines() {
    var ul = $('lines-list'); if (!ul) return;
    ul.innerHTML = '';
    var shown = listNames();
    lines.forEach(function (l) {
      var isActive = l.id === activeId, li = document.createElement('li');
      li.className = 'ln' + (isActive ? ' active' : '');
      li.innerHTML =
        '<div class="li-top"><span class="ln-grip" draggable="true" title="Drag up or down to reorder (lines higher up are drawn on top)">&#x22EE;&#x22EE;</span><input type="color" title="Colour"><input type="checkbox" class="vis" title="Show on the map">' +
        '<span class="name" title="Double-click to rename"></span>' +
        (isActive ? '<span class="badge" title="This is the line you are editing">editing</span>' : '<button data-a="edit" class="ln-edit" title="Edit this line (the one you are editing now is kept)">Edit</button>') + '</div>' +
        '<div class="ln-bottom"><span class="hint ln-stats"></span><span class="ln-icons">' +
        (isActive ? '' : '<label class="ln-ic" title="Show its elevation on the profile chart"><input type="checkbox" class="prof">&#x1F4C8;</label>') +
        (l.times && l.times.length === (isActive ? pts : l.pts).length ? '<button data-a="cal" class="ln-ic" title="Compare this recorded track with the time estimate, to calibrate it">&#x23F1;</button>' : '') +
        '<button data-a="zoom" class="ln-ic" title="Zoom to this line">&#x2316;</button>' +
        '<button data-a="dup" class="ln-ic" title="Duplicate (e.g. to try a variant)">&#x29C9;</button>' +
        '<button data-a="exp" class="ln-ic" title="Download as GPX">&#x1F4BE;</button>' +
        '<button data-a="del" class="ln-ic" title="Delete this line">&#x2715;</button></span></div>';
      var nmEl = li.querySelector('.name'), sn = shown[l.id];
      if (sn && (sn.pre || sn.extra)) {
        if (sn.pre) { var pr = document.createElement('span'); pr.className = 'name-pre'; pr.textContent = '…'; nmEl.appendChild(pr); }
        nmEl.appendChild(document.createTextNode(sn.main));
        if (sn.extra) { var ex = document.createElement('span'); ex.className = 'name-extra'; ex.textContent = ' ' + sn.extra; nmEl.appendChild(ex); }
      } else nmEl.textContent = l.name;
      li.querySelector('.ln-stats').textContent = lineStatsText(l);
      var col = li.querySelector('input[type=color]'); col.value = l.color;
      col.oninput = function () { l.color = col.value; showLine(l); if (isActive) applyActiveStyle(); drawChart(); scheduleLinesSave(); };
      col.onchange = flushLinesSave;
      var vis = li.querySelector('.vis'); vis.checked = l.visible;
      vis.title = isActive ? 'Show on the map (hide it temporarily while you look at other lines)' : 'Show on the map';
      vis.onchange = function () { l.visible = vis.checked; showLine(l); if (isActive) applyActiveStyle(); drawChart(); flushLinesSave(); Planner.emit('lines'); };
      var pr = li.querySelector('.prof');
      if (pr) {
        pr.checked = l.inProfile;
        pr.onchange = function () {
          l.inProfile = pr.checked; scheduleLinesSave();
          if (l.inProfile) {
            if ($('profile-panel').classList.contains('collapsed')) $('pp-toggle').click();
            lineProfile(l).then(drawChart);
          } else drawChart();
        };
      }
      // rename in place: click the name of the line being edited, or double-click any name
      var nameEl = li.querySelector('.name');
      nameEl.title = l.name + '\n' + (isActive ? 'Click to rename' : 'Double-click to rename');
      var startRename = function () {
        var inp = document.createElement('input');
        inp.type = 'text'; inp.className = 'name-edit'; inp.value = l.name;
        nameEl.replaceWith(inp); inp.focus(); inp.select();
        var done = false, finish = function (keep) {
          if (done) return; done = true;
          var nn = inp.value.trim();
          if (keep && nn && nn !== l.name) {
            l.name = nn; if (isActive) $('plan-name').value = nn;
            showLine(l); persist(); flushLinesSave();
          }
          renderLines();
        };
        inp.onkeydown = function (e) { if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); e.stopPropagation(); };
        inp.onblur = function () { finish(true); };
      };
      nameEl.ondblclick = startRename;
      if (isActive) nameEl.onclick = startRename;
      if (!isActive) li.querySelector('[data-a=edit]').onclick = function () { activate(l.id); };
      li.querySelector('[data-a=zoom]').onclick = function () { fitTo(isActive ? pts : l.pts); };
      var calBtn = li.querySelector('[data-a=cal]'); if (calBtn) calBtn.onclick = function () { calibrate([l]); };
      li.querySelector('[data-a=dup]').onclick = function () {
        var c = makeLine(l.name + ' (copy)', (isActive ? pts : l.pts).slice(), l.times ? l.times.slice() : null);
        lines.splice(lines.indexOf(l) + 1, 0, c); showLine(c); renderLines(); scheduleLinesSave();
      };
      li.querySelector('[data-a=exp]').onclick = function () { exportLine(l); };
      li.querySelector('[data-a=del]').onclick = function () {
        var n = (isActive ? pts : l.pts).length;
        if (!confirm('Delete the line "' + l.name + '"' + (n > 1 ? ' (' + fmtKm(totalLength(isActive ? pts : l.pts)) + ')' : ' (empty)') +
                     '?\n\nThis cannot be undone. Use Export first if you want to keep a copy.')) return;
        if (l.layer) map.removeLayer(l.layer);
        lines.splice(lines.indexOf(l), 1);
        if (isActive) {
          if (!lines.length) lines.push(makeLine('Route 1', []));
          activeId = null; activate(lines[0].id);
        }
        renderLines(); drawChart(); scheduleLinesSave();
      };
      // reorder: drag the grip up or down
      li.dataset.id = l.id;
      var grip = li.querySelector('.ln-grip');
      grip.addEventListener('dragstart', function (e) { dragId = l.id; li.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', l.id); e.dataTransfer.setDragImage(li, 10, 10); });
      grip.addEventListener('dragend', function () { dragId = null; li.classList.remove('dragging'); ul.querySelectorAll('.drop-above, .drop-below').forEach(function (x) { x.classList.remove('drop-above', 'drop-below'); }); });
      li.addEventListener('dragover', function (e) {
        if (!dragId || dragId === l.id) return;
        e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move';
        var r = li.getBoundingClientRect(), above = e.clientY < r.top + r.height / 2;
        li.classList.toggle('drop-above', above); li.classList.toggle('drop-below', !above);
      });
      li.addEventListener('dragleave', function () { li.classList.remove('drop-above', 'drop-below'); });
      li.addEventListener('drop', function (e) {
        if (!dragId || dragId === l.id) return;
        e.preventDefault(); e.stopPropagation();
        var r = li.getBoundingClientRect(), above = e.clientY < r.top + r.height / 2;
        var from = lines.findIndex(function (x) { return x.id === dragId; }); if (from < 0) return;
        var moved = lines.splice(from, 1)[0], to = lines.findIndex(function (x) { return x.id === l.id; });
        lines.splice(above ? to : to + 1, 0, moved);
        dragId = null;
        // the map draws the lines in list order: the top of the list on top
        lines.slice().reverse().forEach(function (x) { if (x.layer && x.layer.bringToFront) x.layer.bringToFront(); });
        renderLines(); flushLinesSave(); drawChart(); Planner.emit('lines');
      });
      ul.appendChild(li);
      if (!isActive && !l.prof && l.pts.length > 1) lineProfile(l).then(function () {
        var st = li.querySelector('.ln-stats'); if (st) st.textContent = lineStatsText(l);
        if (l.inProfile) drawChart();
      });
    });
  }
  $('line-new').onclick = function () {
    var l = makeLine('Route ' + (lines.length + 1), []);
    lines.push(l); activate(l.id); scheduleLinesSave();
    toast('New line: click the map to start it.', 3000);
  };
  $('line-width').value = otherWidth;
  $('line-width').oninput = function () {
    otherWidth = +this.value; saved.otherWidth = otherWidth; persist();
    lines.forEach(function (l) { if (l.layer) l.layer.setStyle({ weight: otherWidth }); });
  };

  // ---- import: several files at once, or drop them on the map ----
  function linesFrom(geojson) {
    var out = [];
    (geojson.features || []).forEach(function (f) {
      var g = f.geometry; if (!g) return;
      var props = f.properties || {}, name = props.name || '', ct = props.coordinateProperties || {}, times = ct.times || null;
      if (g.type === 'LineString') out.push({ name: name, pts: g.coordinates.map(function (c) { return [c[1], c[0]]; }), times: times });
      else if (g.type === 'MultiLineString') {
        var all = [], allT = [];
        g.coordinates.forEach(function (l, k) {
          l.forEach(function (c, j) { all.push([c[1], c[0]]); allT.push(times && times[k] ? times[k][j] : null); });
        });
        out.push({ name: name, pts: all, times: times ? allT : null });
      }
    });
    return out.filter(function (l) { return l.pts.length > 1; }).map(function (l) {
      if (l.times && !l.times.some(Boolean)) l.times = null;
      return l;
    });
  }
  function importFiles(files) {
    files = Array.prototype.filter.call(files, function (f) { return /\.(gpx|kml|geojson|json)$/i.test(f.name); });
    if (!files.length) { toast('Choose GPX, KML or GeoJSON files.'); return; }
    Promise.all(files.map(function (f) {
      return f.text().then(function (txt) {
        var gj, ext = f.name.split('.').pop().toLowerCase();
        if (ext === 'gpx' || ext === 'kml') {
          var dom = new DOMParser().parseFromString(txt, 'text/xml');
          gj = ext === 'gpx' ? toGeoJSON.gpx(dom) : toGeoJSON.kml(dom);
        } else gj = JSON.parse(txt);
        if (gj.type === 'Feature') gj = { features: [gj] };
        var ls = linesFrom(gj), base = f.name.replace(/\.(gpx|kml|geojson|json)$/i, '');
        var wp = (gj.features || []).filter(function (ft) { return ft.geometry && ft.geometry.type === 'Point'; }).map(function (ft) {
          var pr = ft.properties || {}, c = ft.geometry.coordinates;
          return { id: Math.random().toString(36).slice(2, 9), lat: c[1], lng: c[0], name: pr.name || '', note: pr.desc || pr.description || pr.cmt || '',
                   type: (function (k) { return /camp|tent/i.test(k) ? 'camp' : /water|drink/i.test(k) ? 'water' : /summit|peak/i.test(k) ? 'summit' : /lodge|hut|shelter/i.test(k) ? 'hut' :
                     /danger/i.test(k) ? 'danger' : /parking/i.test(k) ? 'parking' : /scenic|view/i.test(k) ? 'view' : 'note'; })(pr.type || pr.sym || '') };
        });
        wp.forEach(function (w) { w.sleep = w.type === 'camp'; });
        if (wp.length) {
          if (ls.length) ls[0].wpts = wp;
          else { var alw = activeLine(); if (alw) { alw.wpts = (alw.wpts || []).concat(wp); Planner.emit('waypoints'); } toast(wp.length + ' waypoint' + (wp.length > 1 ? 's' : '') + ' added to the line being edited.', 4000); }
        }
        ls.forEach(function (l, i) { if (!l.name || /^(Route|Track)$/i.test(l.name)) l.name = base + (ls.length > 1 ? ' #' + (i + 1) : ''); });
        if (!ls.length && !wp.length) toast('No lines found in ' + f.name);
        return ls;
      }).catch(function (err) { toast('Could not read ' + f.name + ': ' + err.message, 6000); return []; });
    })).then(function (groups) {
      var all = [].concat.apply([], groups);
      if (!all.length) return;
      addLines(all, true);
      var b = L.latLngBounds([]); all.forEach(function (l) { b.extend(L.latLngBounds(l.pts)); });
      map.fitBounds(b, { padding: [30, 30] });
      toast('Added ' + all.length + ' line' + (all.length > 1 ? 's' : '') + '. Use "Edit" in the Lines list to switch between them.', 5000);
    });
  }
  $('import').onchange = function () { var f = Array.prototype.slice.call(this.files); this.value = ''; importFiles(f); };
  $('lines-import').onclick = function () { $('import').click(); };
  // ---- drop files anywhere on the page: tracks become lines, map images go to "My scanned maps" ----
  (function dropZone() {
    var LINE_EXT = /\.(gpx|kml|geojson|json)$/i;
    var depth = 0;
    function hasFiles(e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') >= 0; }
    function show(on) { $('drop-overlay').hidden = !on; }
    document.addEventListener('dragenter', function (e) { if (!hasFiles(e)) return; e.preventDefault(); depth++; show(true); });
    document.addEventListener('dragover', function (e) { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
    document.addEventListener('dragleave', function (e) { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) show(false); });
    document.addEventListener('drop', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault(); depth = 0; show(false);
      var files = Array.prototype.slice.call(e.dataTransfer.files);
      var lineFiles = files.filter(function (f) { return LINE_EXT.test(f.name); });
      var mapFiles = files.filter(function (f) { return !LINE_EXT.test(f.name); });
      if (lineFiles.length) importFiles(lineFiles);
      if (mapFiles.length) {
        if (Planner.addMapFiles) Planner.addMapFiles(mapFiles);
        else toast('Could not add map images right now.');
      }
    });
  })();

  // ---- load the stored lines (and move older storage over once) ----
  function loadLines() {
    return linesDb.then(function (db) {
      return new Promise(function (resolve) {
        var req = db.transaction('lines').objectStore('lines').getAll();
        req.onsuccess = function () { resolve(req.result || []); };
        req.onerror = function () { resolve([]); };
      });
    }).catch(function () { return []; }).then(function (stored) {
      stored.sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
      lines = stored.map(function (r) { return { id: r.id, name: r.name, pts: r.pts || [], times: r.times || null, color: r.color || nextColor(), visible: r.visible !== false, inProfile: !!r.inProfile, wpts: r.wpts || [] }; });
      var al = activeLine();
      if (!al) {
        al = makeLine(saved.name || 'Route 1', pts);
        lines.unshift(al); activeId = al.id;
      }
      al.pts = pts;                                 // localStorage holds the freshest copy of the line being edited
      $('plan-name').value = al.name;
      (saved.refs || []).forEach(function (r) { var l = makeLine(r.name, r.pts); lines.push(l); });
      linesLoaded = true;
      showAllLines(); applyActiveStyle(); renderLines(); persist(); scheduleLinesSave();
      lines.forEach(function (l) { if (l.inProfile && l.id !== activeId) lineProfile(l).then(drawChart); });
    });
  }

  // ======================================================================
  //  Start-up
  // ======================================================================
  ready = true;
  setMode(mode);
  changed({});
  loadLines();

  // ======================================================================
  //  Colour adjustment for map layers (display only: CSS filters, the files are never changed)
  // ======================================================================
  var ADJ_DEFAULT = { b: 1, c: 1, s: 1, warm: 0, tint: 0, auto: [1, 1, 1] };
  var svgDefs = (function () {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', 0); svg.setAttribute('height', 0); svg.style.position = 'absolute';
    var defs = document.createElementNS(svg.namespaceURI, 'defs'); svg.appendChild(defs); document.body.appendChild(svg);
    return defs;
  })();
  function isDefault(a) { return !a || (a.b === 1 && a.c === 1 && a.s === 1 && !a.warm && !a.tint && (!a.auto || a.auto.join() === '1,1,1')); }
  /** CSS filter for an adjustment; channel gains (white balance) go through an SVG colour matrix. */
  function adjFilter(a, id) {
    if (isDefault(a)) return '';
    var g = a.auto || [1, 1, 1];
    var gr = g[0] * (1 + 0.18 * a.warm) * (1 - 0.06 * a.tint), gg = g[1] * (1 + 0.14 * a.tint), gb = g[2] * (1 - 0.25 * a.warm) * (1 - 0.06 * a.tint);
    var fid = 'cf-' + id, f = document.getElementById(fid);
    if (!f) {
      f = document.createElementNS('http://www.w3.org/2000/svg', 'filter'); f.id = fid; f.setAttribute('color-interpolation-filters', 'sRGB');
      f.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'feColorMatrix')); svgDefs.appendChild(f);
    }
    f.firstChild.setAttribute('type', 'matrix');
    f.firstChild.setAttribute('values', [gr, 0, 0, 0, 0, 0, gg, 0, 0, 0, 0, 0, gb, 0, 0, 0, 0, 0, 1, 0].join(' '));
    return 'url(#' + fid + ') brightness(' + a.b + ') contrast(' + a.c + ') saturate(' + a.s + ')';
  }
  function applyAdjust(layer, a, id) {
    var el = layer && layer.getContainer && layer.getContainer();
    if (el) el.style.filter = adjFilter(a, id);
  }
  /** Gains that make the paper (the brightest common colour) white, measured from a canvas or image. */
  function autoWhite(source) {
    var c = document.createElement('canvas'), w = 400, h = Math.max(1, Math.round(400 * source.height / source.width));
    c.width = w; c.height = h;
    var g = c.getContext('2d'); g.drawImage(source, 0, 0, w, h);
    var d = g.getImageData(0, 0, w, h).data, lum = [];
    for (var i = 0; i < d.length; i += 4) if (d[i + 3] > 200) lum.push([d[i] + d[i + 1] + d[i + 2], i]);
    if (!lum.length) return [1, 1, 1];
    lum.sort(function (a, b) { return b[0] - a[0]; });
    // the brightest 5 % (excluding the very top, which can be glare or the white border) is taken as the paper
    var lo = Math.floor(lum.length * 0.01), hi = Math.max(lo + 1, Math.floor(lum.length * 0.06)), sum = [0, 0, 0];
    for (var k = lo; k < hi; k++) { var j = lum[k][1]; sum[0] += d[j]; sum[1] += d[j + 1]; sum[2] += d[j + 2]; }
    var n = hi - lo, ref = Math.max(sum[0], sum[1], sum[2]) / n;
    return sum.map(function (v) { var m = v / n; return Math.min(1.6, Math.max(0.6, ref / Math.max(m, 1) * (250 / Math.max(ref, 1)))); });
  }
  /** Sliders for an adjustment object; onChange() is called after every change. getSource() returns an image/canvas for Auto white, or null. */
  function adjustUI(a, onChange, getSource) {
    var box = document.createElement('div'); box.className = 'adj';
    var defs = [['b', 'Brightness', 0.5, 1.6, 0.02], ['c', 'Contrast', 0.5, 2, 0.02], ['s', 'Saturation', 0, 2.5, 0.05],
                ['warm', 'Warmth', -1, 1, 0.05], ['tint', 'Tint', -1, 1, 0.05]];
    var inputs = {};
    defs.forEach(function (d) {
      var row = document.createElement('label'); row.className = 'adj-row';
      row.innerHTML = '<span></span><input type="range"><output></output>';
      row.querySelector('span').textContent = d[1];
      var inp = row.querySelector('input'), out = row.querySelector('output');
      inp.min = d[2]; inp.max = d[3]; inp.step = d[4]; inp.value = a[d[0]];
      var show = function () { out.textContent = d[0] === 'warm' || d[0] === 'tint' ? (a[d[0]] > 0 ? '+' : '') + Math.round(a[d[0]] * 100) : Math.round(a[d[0]] * 100) + '%'; };
      inp.oninput = function () { a[d[0]] = +inp.value; show(); onChange(); };
      inp.ondblclick = function () { a[d[0]] = ADJ_DEFAULT[d[0]]; inp.value = a[d[0]]; show(); onChange(); };
      show(); inputs[d[0]] = { inp: inp, show: show };
      box.appendChild(row);
    });
    var btns = document.createElement('div'); btns.className = 'btns';
    if (getSource) {
      var au = document.createElement('button'); au.textContent = 'Auto white'; au.title = 'Make the paper white (removes a yellow or grey scan tint)';
      au.onclick = function () {
        var src = getSource();
        Promise.resolve(src).then(function (img) {
          if (!img) { toast('Show the map first, then try again.'); return; }
          a.auto = autoWhite(img); onChange();
        });
      };
      btns.appendChild(au);
    }
    var rs = document.createElement('button'); rs.textContent = 'Reset';
    rs.onclick = function () {
      Object.keys(ADJ_DEFAULT).forEach(function (k) { a[k] = Array.isArray(ADJ_DEFAULT[k]) ? ADJ_DEFAULT[k].slice() : ADJ_DEFAULT[k]; });
      Object.keys(inputs).forEach(function (k) { inputs[k].inp.value = a[k]; inputs[k].show(); });
      onChange();
    };
    btns.appendChild(rs);
    box.appendChild(btns);
    return box;
  }
  function newAdjust(o) { var a = JSON.parse(JSON.stringify(ADJ_DEFAULT)); if (o) Object.keys(o).forEach(function (k) { a[k] = o[k]; }); return a; }

  // ---- base map colours, remembered per base layer ----
  saved.baseAdjust = saved.baseAdjust || {};
  function currentBaseName() { var n = null; Object.keys(baseMaps).forEach(function (k) { if (map.hasLayer(baseMaps[k])) n = k; }); return n; }
  function renderBaseAdjust() {
    var name = currentBaseName(), host = $('base-adjust');
    if (!host || !name) return;
    var a = saved.baseAdjust[name] = newAdjust(saved.baseAdjust[name]);
    host.innerHTML = '';
    var cap = document.createElement('div'); cap.className = 'hint'; cap.textContent = 'For: ' + name; host.appendChild(cap);
    host.appendChild(adjustUI(a, function () { applyAdjust(baseMaps[name], a, 'base'); persist(); }, null));
    applyAdjust(baseMaps[name], a, 'base');
  }
  map.on('baselayerchange', function () { setTimeout(renderBaseAdjust, 0); });
  renderBaseAdjust();

  Planner.adjust = { ui: adjustUI, apply: applyAdjust, make: newAdjust };
  Planner.elevation = { load: loadDem, at: elevSync, tile: demTileZ, Z: DEM_Z };
  Planner.getTrack = function () { return pts.slice(); };
  Planner.stats = function () { return prof ? sectionStats(0, prof.d.length - 1) : null; };
  // shared helpers and state for the feature modules
  Planner.util = { dist: dist, resample: resample, fmtKm: fmtKm, fmtTime: fmtTime, escapeXml: escapeXml, ll: ll, copyText: copyText, $: $ };
  Planner.saved = saved;
  Planner.wasFolded = function (id) { return Planner_foldedAtStart.indexOf(id) >= 0; };
  /** Was the fold <details id> open last time (def if never toggled)? */
  Planner.isOpen = function (id, def) { return Planner_openState[id] !== undefined ? Planner_openState[id] : !!def; };
  Planner.persist = persist;
  Planner.profile = function () { return prof; };
  Planner.points = function () { return pts; };
  Planner.setPoints = function (p) { snapshot(); pts = p; changed(); };
  Planner.routeTo = function (q) { if (!pts.length) { snapshot(); pts.push(q); changed(); } else routeTo(q); };
  Planner.activeLine = activeLine;
  Planner.allLines = function () { return lines; };
  Planner.newLine = function (name, p, times) { var l = makeLine(name, p, times); lines.push(l); activate(l.id); scheduleLinesSave(); return l; };
  Planner.saveLines = function () { scheduleLinesSave(); };
  Planner.redraw = function () { drawChart(); };
  Planner.sectionStats = function (i0, i1) { return prof ? sectionStats(i0, i1) : null; };
  Planner.walkTime = function (i0, i1) { return prof ? walkTime(i0, i1) + (i0 === 0 && i1 === prof.d.length - 1 ? longStops() : 0) : 0; };
  Planner.timeCfg = function () { return timeCfg; };
  Planner.estimate = function () { return prof && prof.d.length ? estimateCurve() : null; };   // hours from the start at each profile sample
  Planner.showMenu = showMenu;
  Planner.emit('ready');
})();
