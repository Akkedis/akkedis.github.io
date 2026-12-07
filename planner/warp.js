/* Image-to-map transformations for scanned or photographed maps, and a Leaflet layer that draws a warped image.

   Methods (from image pixels u,v to Web Mercator metres):
     similarity  - shift, scale, rotation (2+ points)
     affine      - plus skew; a flat scan (3+ points)
     projective  - perspective; a photo taken at an angle (4+ points)
     tps         - thin-plate spline "rubber sheet"; warped or folded paper (6+ points), exact at every point
   Each fit is checked by leaving one point out at a time and predicting it ("check error"), so methods that
   always pass through the points (like the rubber sheet) can still be compared fairly.
   The layer cuts the image into a mesh of small triangles and draws each with its own affine transform. */
(function () {
  'use strict';
  var CRS = L.CRS.EPSG3857;
  var METHODS = {
    similarity: { label: 'Shift, scale and rotate', min: 2, rank: 0 },
    affine: { label: 'Flat scan (affine)', min: 3, rank: 1 },
    projective: { label: 'Photo at an angle (perspective)', min: 4, rank: 2 },
    tps: { label: 'Warped paper (rubber sheet)', min: 6, rank: 3 }
  };

  // ---------------------------------------------------------------- linear algebra
  /** Solve A x = b (A is n x n, arrays of rows) by Gaussian elimination with partial pivoting. */
  function solve(A, b) {
    var n = b.length, M = A.map(function (row, i) { return row.slice().concat([b[i]]); });
    for (var c = 0; c < n; c++) {
      var p = c;
      for (var r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-12) return null;
      var t = M[c]; M[c] = M[p]; M[p] = t;
      for (r = c + 1; r < n; r++) {
        var f = M[r][c] / M[c][c];
        if (f) for (var k = c; k <= n; k++) M[r][k] -= f * M[c][k];
      }
    }
    var x = new Array(n);
    for (var i = n - 1; i >= 0; i--) {
      var s = M[i][n];
      for (var j = i + 1; j < n; j++) s -= M[i][j] * x[j];
      x[i] = s / M[i][i];
    }
    return x;
  }
  /** Least squares: minimise |A x - b| through the normal equations. */
  function lsq(A, b) {
    var m = A[0].length, N = [], v = [];
    for (var i = 0; i < m; i++) {
      N.push(new Array(m).fill(0)); v.push(0);
      for (var r = 0; r < A.length; r++) {
        v[i] += A[r][i] * b[r];
        for (var j = 0; j < m; j++) N[i][j] += A[r][i] * A[r][j];
      }
    }
    return solve(N, v);
  }

  // ---------------------------------------------------------------- normalisation (keeps the maths well conditioned)
  function normaliser(xs, ys) {
    var n = xs.length, mx = 0, my = 0, s = 0;
    for (var i = 0; i < n; i++) { mx += xs[i] / n; my += ys[i] / n; }
    for (i = 0; i < n; i++) s += ((xs[i] - mx) * (xs[i] - mx) + (ys[i] - my) * (ys[i] - my)) / n;
    s = Math.sqrt(s) || 1;
    return { f: function (x, y) { return [(x - mx) / s, (y - my) / s]; }, b: function (x, y) { return [x * s + mx, y * s + my]; } };
  }

  // ---------------------------------------------------------------- the fitters; each returns F(un, vn) -> [Xn, Yn] in normalised space, or null
  function fitSimilarity(P) {
    var sr = 0, si = 0, sw = 0;
    P.forEach(function (p) { sr += p.X * p.u - p.Y * p.v; si += p.Y * p.u + p.X * p.v; sw += p.u * p.u + p.v * p.v; });
    if (!sw) return null;
    var ar = sr / sw, ai = si / sw;     // complex z = a * (u - i v): image y points down, map Y up
    var mu = 0, mv = 0, mX = 0, mY = 0, n = P.length;
    P.forEach(function (p) { mu += p.u / n; mv += p.v / n; mX += p.X / n; mY += p.Y / n; });
    // refit around the centroid of this subset
    sr = si = sw = 0;
    P.forEach(function (p) { var u = p.u - mu, v = p.v - mv, X = p.X - mX, Y = p.Y - mY; sr += X * u - Y * v; si += Y * u + X * v; sw += u * u + v * v; });
    if (!sw) return null;
    ar = sr / sw; ai = si / sw;
    return function (u, v) { u -= mu; v -= mv; return [ar * u + ai * v + mX, ai * u - ar * v + mY]; };
  }
  function fitAffine(P) {
    if (P.length < 3) return null;
    var A = P.map(function (p) { return [p.u, p.v, 1]; });
    var cx = lsq(A, P.map(function (p) { return p.X; })), cy = lsq(A, P.map(function (p) { return p.Y; }));
    if (!cx || !cy) return null;
    return function (u, v) { return [cx[0] * u + cx[1] * v + cx[2], cy[0] * u + cy[1] * v + cy[2]]; };
  }
  function fitProjective(P, corners) {
    if (P.length < 4) return null;
    var A = [], b = [];
    P.forEach(function (p) {
      A.push([p.u, p.v, 1, 0, 0, 0, -p.u * p.X, -p.v * p.X]); b.push(p.X);
      A.push([0, 0, 0, p.u, p.v, 1, -p.u * p.Y, -p.v * p.Y]); b.push(p.Y);
    });
    var h = lsq(A, b);
    if (!h) return null;
    // the horizon (denominator 0) must not cross the image
    var dens = corners.map(function (c) { return h[6] * c[0] + h[7] * c[1] + 1; });
    if (dens.some(function (d) { return d <= 0.05; })) return null;
    return function (u, v) {
      var w = h[6] * u + h[7] * v + 1;
      return [(h[0] * u + h[1] * v + h[2]) / w, (h[3] * u + h[4] * v + h[5]) / w];
    };
  }
  function fitTps(P) {
    var n = P.length;
    if (n < 3) return null;
    function U(r2) { return r2 > 0 ? r2 * Math.log(r2) / 2 : 0; }   // r^2 log r, written with r^2
    var M = [], bx = [], by = [];
    for (var i = 0; i < n; i++) {
      var row = [];
      for (var j = 0; j < n; j++) {
        var du = P[i].u - P[j].u, dv = P[i].v - P[j].v;
        row.push(U(du * du + dv * dv) + (i === j ? 1e-9 : 0));
      }
      row.push(1, P[i].u, P[i].v);
      M.push(row); bx.push(P[i].X); by.push(P[i].Y);
    }
    [function (p) { return 1; }, function (p) { return p.u; }, function (p) { return p.v; }].forEach(function (g) {
      M.push(P.map(g).concat([0, 0, 0])); bx.push(0); by.push(0);
    });
    var wx = solve(M, bx), wy = solve(M, by);
    if (!wx || !wy) return null;
    return function (u, v) {
      var X = wx[n] + wx[n + 1] * u + wx[n + 2] * v, Y = wy[n] + wy[n + 1] * u + wy[n + 2] * v;
      for (var k = 0; k < n; k++) {
        var du = u - P[k].u, dv = v - P[k].v, q = U(du * du + dv * dv);
        X += wx[k] * q; Y += wy[k] * q;
      }
      return [X, Y];
    };
  }
  var FITTERS = { similarity: fitSimilarity, affine: fitAffine, projective: fitProjective, tps: fitTps };

  // ---------------------------------------------------------------- fit with checking
  /**
   * fit(gcps, method, w, h) -> { kind, label, auto, T(u,v)->LatLng, errs[], rms, options[] } or null
   * gcps: [{u, v, lat, lng}]; method: 'auto' or a key of METHODS.
   */
  function fit(gcps, method, w, h) {
    var n = gcps.length;
    if (n < 2) return null;
    var merc = gcps.map(function (g) { return CRS.project(L.latLng(g.lat, g.lng)); });
    var ni = normaliser(gcps.map(function (g) { return g.u; }), gcps.map(function (g) { return g.v; }));
    var nm = normaliser(merc.map(function (p) { return p.x; }), merc.map(function (p) { return p.y; }));
    var P = gcps.map(function (g, i) { var a = ni.f(g.u, g.v), b = nm.f(merc[i].x, merc[i].y); return { u: a[0], v: a[1], X: b[0], Y: b[1] }; });
    var corners = [[0, 0], [w, 0], [0, h], [w, h], [w / 2, h / 2]].map(function (c) { return ni.f(c[0], c[1]); });
    var cosl = gcps.map(function (g) { return Math.cos(g.lat * Math.PI / 180); });
    function groundErr(i, Fn) {
      var pr = nm.b.apply(null, Fn(P[i].u, P[i].v)), dx = pr[0] - merc[i].x, dy = pr[1] - merc[i].y;
      return Math.sqrt(dx * dx + dy * dy) * cosl[i];
    }
    // many points (e.g. found from a printed grid): fit on an even subset of at most 300 (hand-placed points always
    // included); the others are then genuine held-out checks
    var S = [], MAXFIT = 300, nGrid = gcps.filter(function (g) { return g.grid; }).length;
    if (nGrid >= 20) {
      // plenty of grid crossings: they define the fit; hand-placed points become checks (their error shows if they are rough)
      var gi = [];
      gcps.forEach(function (g, i) { if (g.grid) gi.push(i); });
      var st = gi.length / Math.min(gi.length, MAXFIT);
      for (var q0 = 0; q0 < Math.min(gi.length, MAXFIT); q0++) S.push(gi[Math.floor(q0 * st)]);
    } else if (n <= MAXFIT) for (var i0 = 0; i0 < n; i0++) S.push(i0);
    else {
      var manual = [], gridIdx = [];
      gcps.forEach(function (g, i) { (g.grid ? gridIdx : manual).push(i); });
      var room = Math.max(0, MAXFIT - manual.length), stride = gridIdx.length / Math.max(1, room);
      S = manual.slice();
      for (var q = 0; q < room && Math.floor(q * stride) < gridIdx.length; q++) S.push(gridIdx[Math.floor(q * stride)]);
    }
    var inS = new Uint8Array(n); S.forEach(function (i) { inS[i] = 1; });
    function evaluate(kind) {
      var fitter = FITTERS[kind], PS = S.map(function (i) { return P[i]; }), F = fitter(PS, corners);
      if (!F) return null;
      var r = { kind: kind, F: F, errs: null, rms: null, resid: gcps.map(function (_, i) { return groundErr(i, F); }) };
      var m = S.length;
      if (m > METHODS[kind].min) {
        var errs = new Array(n);
        for (var i = 0; i < n; i++) if (!inS[i]) errs[i] = groundErr(i, F);      // not used in the fit: a real check
        if (m <= 60) {
          // leave one out
          for (var k = 0; k < m; k++) {
            var Fi = fitter(PS.slice(0, k).concat(PS.slice(k + 1)), corners);
            errs[S[k]] = Fi ? groundErr(S[k], Fi) : Infinity;
          }
        } else {
          // five-fold: each fifth predicted from the other four
          for (var fold = 0; fold < 5; fold++) {
            var train = [], test = [];
            S.forEach(function (idx, j) { (j % 5 === fold ? test : train).push(idx); });
            var Ff = fitter(train.map(function (idx) { return P[idx]; }), corners);
            test.forEach(function (idx) { errs[idx] = Ff ? groundErr(idx, Ff) : Infinity; });
          }
        }
        r.errs = errs;
        // with grid crossings, the headline figure is theirs; hand-placed checks are listed point by point
        var use = errs.filter(function (e, i) { return nGrid >= 20 ? gcps[i].grid : true; });
        r.rms = Math.sqrt(use.reduce(function (s2, e) { return s2 + e * e; }, 0) / use.length);
      }
      return r;
    }
    var results = {};
    Object.keys(METHODS).forEach(function (k) { if (n >= METHODS[k].min) results[k] = evaluate(k); });
    var options = Object.keys(results).filter(function (k) { return results[k]; }).map(function (k) {
      return { kind: k, label: METHODS[k].label, rms: results[k].rms };
    });
    var pick = null, auto = method === 'auto' || !method || !results[method];
    if (!auto) pick = results[method];
    else {
      // the method that predicts left-out points best; a simpler one wins unless the other is clearly better
      var scored = options.filter(function (o) { return isFinite(o.rms); });
      if (scored.length) {
        scored.sort(function (a, b) { return METHODS[a.kind].rank - METHODS[b.kind].rank; });
        var best = scored[0];
        scored.forEach(function (o) { if (o.rms < best.rms * 0.85) best = o; });
        pick = results[best.kind];
      } else pick = results.affine || results.similarity;   // too few points to check
    }
    if (!pick) return null;
    var F = pick.F;
    return {
      kind: pick.kind, label: METHODS[pick.kind].label, auto: auto, requested: method || 'auto',
      errs: pick.errs, rms: pick.rms, resid: pick.resid, options: options,
      T: function (u, v) { var a = ni.f(u, v), b = nm.b.apply(null, F(a[0], a[1])); return CRS.unproject(L.point(b[0], b[1])); }
    };
  }

  // ---------------------------------------------------------------- image pyramid (smaller copies for zoomed-out views)
  /** levels: [{f:1, img}, {f:2, img}, {f:4, img}, ...] down to ~512 px; built once per image. */
  function pyramid(img) {
    if (img._pyr) return img._pyr;
    var levels = [{ f: 1, img: img }], cur = img, f = 1;
    while (Math.max(cur.width, cur.height) > 1024) {
      var c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(cur.width / 2)); c.height = Math.max(1, Math.round(cur.height / 2));
      var g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(cur, 0, 0, c.width, c.height);
      f *= 2; levels.push({ f: f, img: c }); cur = c;
    }
    img._pyr = levels;
    return levels;
  }
  /** The coarsest level that is still at least as sharp as needed (srcPerScreen = source pixels per screen pixel). */
  function pickLevel(levels, srcPerScreen) {
    var best = levels[0];
    levels.forEach(function (l) { if (l.f <= srcPerScreen * 1.0001) best = l; });
    return best;
  }
  /** Plain (unwarped) image in a CRS.Simple map, drawn as tiles from the pyramid: smooth zooming of large scans. */
  var ImageLayer = L.GridLayer.extend({
    options: { tileSize: 256, maxZoom: 6, minZoom: -10, updateWhenIdle: false, keepBuffer: 1 },
    initialize: function (image, w, h, options) {
      L.setOptions(this, options);
      this._img = image; this._w = w; this._h = h;
      this.options.bounds = L.latLngBounds([-h, 0], [0, w]);
    },
    createTile: function (coords, done) {
      var tile = document.createElement('canvas'), ts = this.getTileSize(), self = this;
      tile.width = ts.x; tile.height = ts.y;
      Promise.resolve(this._img).then(function (img) {
        if (img) {
          var scale = Math.pow(2, coords.z), u0 = coords.x * ts.x / scale, v0 = coords.y * ts.y / scale, span = ts.x / scale;
          var lv = pickLevel(pyramid(img), 1 / scale), g = tile.getContext('2d');
          // past full size, show crisp pixels (easier to click a point exactly) instead of a blur
          g.imageSmoothingEnabled = scale <= 1.5; g.imageSmoothingQuality = 'high';
          var su = u0 / lv.f, sv = v0 / lv.f, sw = span / lv.f, sh = ts.y / scale / lv.f;
          // clip the source rectangle to the image and draw the matching part of the tile
          var cu0 = Math.max(0, su), cv0 = Math.max(0, sv), cu1 = Math.min(lv.img.width, su + sw), cv1 = Math.min(lv.img.height, sv + sh);
          if (cu1 > cu0 && cv1 > cv0)
            g.drawImage(lv.img, cu0, cv0, cu1 - cu0, cv1 - cv0, (cu0 - su) / sw * ts.x, (cv0 - sv) / sh * ts.y, (cu1 - cu0) / sw * ts.x, (cv1 - cv0) / sh * ts.y);
        }
        done(null, tile);
      }, function (e) { done(e, tile); });
      return tile;
    }
  });

  // ---------------------------------------------------------------- the warped image layer
  var MeshLayer = L.GridLayer.extend({
    options: { tileSize: 256, pane: 'georefPane', maxZoom: 22, updateWhenIdle: false, keepBuffer: 1 },
    initialize: function (image, w, h, options) {
      L.setOptions(this, options);
      this._img = image; this._w = w; this._h = h; this._mesh = null;
    },
    setFit: function (f) {
      var N = f.kind === 'tps' ? 40 : f.kind === 'projective' ? 20 : 2;
      var nx = N, ny = Math.max(2, Math.round(N * this._h / this._w)) || N, pts = [], bounds = L.latLngBounds([]);
      for (var j = 0; j <= ny; j++) for (var i = 0; i <= nx; i++) {
        var u = this._w * i / nx, v = this._h * j / ny, ll = f.T(u, v), p0 = CRS.latLngToPoint(ll, 0);
        pts.push({ u: u, v: v, x: p0.x, y: p0.y }); bounds.extend(ll);
      }
      this._mesh = { nx: nx, ny: ny, pts: pts };
      this.options.bounds = bounds.pad(0.02);
      if (this._map) this.redraw();
      return this;
    },
    createTile: function (coords, done) {
      var tile = document.createElement('canvas'), ts = this.getTileSize();
      tile.width = ts.x; tile.height = ts.y;
      var self = this;
      Promise.resolve(this._img).then(function (img) {
        if (img && self._mesh) self._drawTile(tile.getContext('2d'), img, coords, ts);
        done(null, tile);
      }, function (e) { done(e, tile); });
      return tile;
    },
    _drawTile: function (g, img, coords, ts) {
      drawRegion(this._mesh, g, pyramid(img), Math.pow(2, coords.z), coords.x * ts.x, coords.y * ts.y, ts.x, ts.y);
    }
  });
  /** Draw the warped image into a canvas region: world (zoom 0) coordinates scaled by sc, offset by ox/oy. */
  function drawRegion(m, g, levels, sc, ox, oy, w, h) {
    // pick the pyramid level from how many source pixels fall on one output pixel
    var a0 = m.pts[0], a1 = m.pts[1];
    var srcPerOut = Math.abs(a1.u - a0.u) / (Math.hypot(a1.x - a0.x, a1.y - a0.y) * sc || 1);
    var lv = pickLevel(levels, srcPerOut), img = lv.img, f = lv.f;
    var P = m.pts.map(function (p) { return { u: p.u / f, v: p.v / f, x: p.x * sc - ox, y: p.y * sc - oy }; });
    g.imageSmoothingQuality = 'high';
    for (var j = 0; j < m.ny; j++) for (var i = 0; i < m.nx; i++) {
      var a = P[j * (m.nx + 1) + i], b = P[j * (m.nx + 1) + i + 1], c = P[(j + 1) * (m.nx + 1) + i + 1], d = P[(j + 1) * (m.nx + 1) + i];
      var minx = Math.min(a.x, b.x, c.x, d.x), maxx = Math.max(a.x, b.x, c.x, d.x), miny = Math.min(a.y, b.y, c.y, d.y), maxy = Math.max(a.y, b.y, c.y, d.y);
      if (maxx < 0 || maxy < 0 || minx > w || miny > h) continue;
      drawTriangle(g, img, a, b, c); drawTriangle(g, img, a, c, d);
    }
  }

  // ---------------------------------------------------------------- export as a GeoTIFF (Web Mercator, north up)
  /**
   * exportGeoTiff(img, w, h, fit, opts) -> Promise<Blob>
   * Renders the warped map at about the scan's own resolution into 512 px JPEG tiles and writes a tiled GeoTIFF
   * (EPSG:3857). The correction is baked into the pixels, so any GIS or map app can read it.
   */
  function exportGeoTiff(img, w, h, f, opts) {
    opts = opts || {};
    var R = 6378137, WORLD = 2 * Math.PI * R;     // metres across the zoom-0 world (256 px)
    var mesh = new MeshLayer(img, w, h).setFit(f)._mesh;
    // native resolution: world units per source pixel, measured across the middle of the image
    var c0 = CRS.latLngToPoint(f.T(w / 2 - 50, h / 2), 0), c1 = CRS.latLngToPoint(f.T(w / 2 + 50, h / 2), 0);
    var unitsPerPx = c0.distanceTo(c1) / 100;
    var xs = mesh.pts.map(function (p) { return p.x; }), ys = mesh.pts.map(function (p) { return p.y; });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    var sc = 1 / unitsPerPx, W = Math.ceil((x1 - x0) * sc), H = Math.ceil((y1 - y0) * sc);
    var maxPx = opts.maxPixels || 150e6;
    if (W * H > maxPx) { var k = Math.sqrt(maxPx / (W * H)); sc *= k; W = Math.ceil(W * k); H = Math.ceil(H * k); }
    var TS = 512, across = Math.ceil(W / TS), down = Math.ceil(H / TS), tiles = [], n = across * down, done = 0;
    var cv = document.createElement('canvas'); cv.width = cv.height = TS;
    var g = cv.getContext('2d');
    var mPerPx = WORLD / 256 / sc, X0 = x0 / 256 * WORLD - WORLD / 2, Y0 = WORLD / 2 - y0 / 256 * WORLD;
    function tileBlob(i) {
      var tx = i % across, ty = Math.floor(i / across);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.fillStyle = '#fff'; g.fillRect(0, 0, TS, TS);
      drawRegion(mesh, g, pyramid(img), sc, x0 * sc + tx * TS, y0 * sc + ty * TS, TS, TS);
      g.setTransform(1, 0, 0, 1, 0, 0);
      return new Promise(function (res) { cv.toBlob(res, 'image/jpeg', opts.quality || 0.9); })
        .then(function (b) { return b.arrayBuffer(); });
    }
    var chain = Promise.resolve();
    for (var i = 0; i < n; i++) (function (i) {
      chain = chain.then(function () { return tileBlob(i); }).then(function (buf) {
        tiles.push(new Uint8Array(buf)); done++;
        if (opts.progress && (done % 8 === 0 || done === n)) opts.progress(done / n);
      });
    })(i);
    return chain.then(function () { return writeTiff(W, H, TS, tiles, mPerPx, X0, Y0); });
  }
  /**
   * exportJpegWorld(img, w, h, fit, opts) -> Promise<Blob> (a ZIP)
   * A plain north-up JPEG of the corrected map (opens in any photo viewer) with a world file (.jgw) and
   * projection file (.prj, Web Mercator) so GIS and map apps can place it.
   */
  function exportJpegWorld(img, w, h, f, opts) {
    opts = opts || {};
    var R = 6378137, WORLD = 2 * Math.PI * R;
    var mesh = new MeshLayer(img, w, h).setFit(f)._mesh;
    var c0 = CRS.latLngToPoint(f.T(w / 2 - 50, h / 2), 0), c1 = CRS.latLngToPoint(f.T(w / 2 + 50, h / 2), 0);
    var sc = 100 / c0.distanceTo(c1);
    var xs = mesh.pts.map(function (p) { return p.x; }), ys = mesh.pts.map(function (p) { return p.y; });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    var W = Math.ceil((x1 - x0) * sc), H = Math.ceil((y1 - y0) * sc);
    // one canvas: keep within what browsers allow (16384 px a side, ~100 million pixels)
    var k = Math.min(1, 16384 / W, 16384 / H, Math.sqrt((opts.maxPixels || 100e6) / (W * H)));
    sc *= k; W = Math.ceil((x1 - x0) * sc); H = Math.ceil((y1 - y0) * sc);
    var cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    var g = cv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    drawRegion(mesh, g, pyramid(img), sc, x0 * sc, y0 * sc, W, H);
    g.setTransform(1, 0, 0, 1, 0, 0);
    var mPerPx = WORLD / 256 / sc, X0 = x0 / 256 * WORLD - WORLD / 2, Y0 = WORLD / 2 - y0 / 256 * WORLD;
    var base = (opts.name || 'map').replace(/[^\w\- .]+/g, '_');
    var jgw = [mPerPx, 0, 0, -mPerPx, X0 + mPerPx / 2, Y0 - mPerPx / 2].map(function (v) { return v.toFixed(10); }).join('\r\n') + '\r\n';
    var prj = 'PROJCS["WGS_1984_Web_Mercator_Auxiliary_Sphere",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],' +
      'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Mercator_Auxiliary_Sphere"],PARAMETER["False_Easting",0.0],' +
      'PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",0.0],PARAMETER["Standard_Parallel_1",0.0],PARAMETER["Auxiliary_Sphere_Type",0.0],UNIT["Meter",1.0]]';
    return new Promise(function (res, rej) { cv.toBlob(function (b) { b ? res(b) : rej(new Error('the image is too large for this browser')); }, 'image/jpeg', opts.quality || 0.9); })
      .then(function (b) { return b.arrayBuffer(); })
      .then(function (jpg) {
        var enc = new TextEncoder();
        // GDAL / QGIS read the coordinate system from .aux.xml; ArcGIS and others from .prj
        var aux = '<PAMDataset>\n  <SRS>' + prj.replace(/"/g, '&quot;') + '</SRS>\n</PAMDataset>\n';
        return zipStore([[base + '.jpg', new Uint8Array(jpg)], [base + '.jgw', enc.encode(jgw)], [base + '.prj', enc.encode(prj)],
                         [base + '.jpg.aux.xml', enc.encode(aux)]]);
      });
  }
  /** Minimal ZIP writer (stored, no compression; JPEG is already compressed). */
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(d) { var c = 0xFFFFFFFF; for (var i = 0; i < d.length; i++) c = CRC_TABLE[(c ^ d[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function zipStore(files) {
    var parts = [], central = [], offset = 0, enc = new TextEncoder();
    files.forEach(function (f) {
      var name = enc.encode(f[0]), data = f[1], crc = crc32(data);
      var lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true);
      parts.push(lh.buffer, name, data);
      var ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
      ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true);
      ch.setUint32(42, offset, true);
      central.push(ch.buffer, name);
      offset += 30 + name.length + data.length;
    });
    var cdSize = central.reduce(function (s2, b) { return s2 + b.byteLength; }, 0);
    var end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    return new Blob(parts.concat(central, [end.buffer]), { type: 'application/zip' });
  }

  /** JPEG sampling factors of the first colour component, from a JPEG's SOF marker (browsers usually use 2x2). */
  function jpegSampling(d) {
    for (var i = 2; i < d.length - 10; ) {
      if (d[i] !== 0xFF) { i++; continue; }
      var m = d[i + 1], len = (d[i + 2] << 8) | d[i + 3];
      if (m >= 0xC0 && m <= 0xC2) { var hv = d[i + 11]; return [hv >> 4, hv & 15]; }
      if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
      i += 2 + len;
    }
    return [2, 2];
  }
  /** Minimal tiled GeoTIFF writer: JPEG tiles (each a complete JPEG), YCbCr, EPSG:3857. */
  function writeTiff(W, H, TS, tiles, mPerPx, X0, Y0) {
    var samp = jpegSampling(tiles[0]);
    var entries = [];   // [tag, type, values]
    var SHORT = 3, LONG = 4, DOUBLE = 12;
    var geoKeys = [1, 1, 0, 4, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, 3857, 3076, 0, 1, 9001];
    entries.push([256, LONG, [W]], [257, LONG, [H]], [258, SHORT, [8, 8, 8]], [259, SHORT, [7]], [262, SHORT, [6]],
                 [277, SHORT, [3]], [284, SHORT, [1]], [322, SHORT, [TS]], [323, SHORT, [TS]],
                 [324, LONG, tiles.map(function () { return 0; })], [325, LONG, tiles.map(function (t) { return t.length; })],
                 [339, SHORT, [1, 1, 1]], [530, SHORT, samp],
                 [33550, DOUBLE, [mPerPx, mPerPx, 0]], [33922, DOUBLE, [0, 0, 0, X0, Y0, 0]], [34735, SHORT, geoKeys]);
    entries.sort(function (a, b) { return a[0] - b[0]; });
    var size = { 3: 2, 4: 4, 12: 8 };
    var ifdOff = 8, ifdLen = 2 + entries.length * 12 + 4, extra = ifdOff + ifdLen;
    var layout = entries.map(function (e) {
      var bytes = size[e[1]] * e[2].length, at = bytes > 4 ? extra : -1;
      if (bytes > 4) { extra += bytes; if (extra % 2) extra++; }
      return { e: e, bytes: bytes, at: at };
    });
    var dataStart = extra, offs = [], o = dataStart;
    tiles.forEach(function (t) { offs.push(o); o += t.length; });
    layout.forEach(function (l) { if (l.e[0] === 324) l.e[2] = offs; });
    var head = new ArrayBuffer(dataStart), dv = new DataView(head);
    dv.setUint16(0, 0x4949); dv.setUint16(2, 42, true); dv.setUint32(4, ifdOff, true);
    dv.setUint16(ifdOff, entries.length, true);
    function put(pos, type, vals) {
      vals.forEach(function (v, i) {
        if (type === SHORT) dv.setUint16(pos + 2 * i, v, true);
        else if (type === LONG) dv.setUint32(pos + 4 * i, v, true);
        else dv.setFloat64(pos + 8 * i, v, true);
      });
    }
    layout.forEach(function (l, k) {
      var p = ifdOff + 2 + k * 12;
      dv.setUint16(p, l.e[0], true); dv.setUint16(p + 2, l.e[1], true); dv.setUint32(p + 4, l.e[2].length, true);
      if (l.at < 0) put(p + 8, l.e[1], l.e[2]); else { dv.setUint32(p + 8, l.at, true); put(l.at, l.e[1], l.e[2]); }
    });
    dv.setUint32(ifdOff + 2 + entries.length * 12, 0, true);
    return new Blob([head].concat(tiles), { type: 'image/tiff' });
  }

  /** Draw the part of img inside source triangle (s0,s1,s2) onto destination triangle (same points, x/y). */
  function drawTriangle(g, img, p0, p1, p2) {
    var det = (p1.u - p0.u) * (p2.v - p0.v) - (p2.u - p0.u) * (p1.v - p0.v);
    if (!det) return;
    // affine from (u,v) to (x,y)
    var a = ((p1.x - p0.x) * (p2.v - p0.v) - (p2.x - p0.x) * (p1.v - p0.v)) / det;
    var c = ((p2.x - p0.x) * (p1.u - p0.u) - (p1.x - p0.x) * (p2.u - p0.u)) / det;
    var b = ((p1.y - p0.y) * (p2.v - p0.v) - (p2.y - p0.y) * (p1.v - p0.v)) / det;
    var d = ((p2.y - p0.y) * (p1.u - p0.u) - (p1.y - p0.y) * (p2.u - p0.u)) / det;
    var e = p0.x - a * p0.u - c * p0.v, f = p0.y - b * p0.u - d * p0.v;
    // clip to the triangle, grown by about half a pixel so neighbouring triangles leave no hairline gaps
    var cx = (p0.x + p1.x + p2.x) / 3, cy = (p0.y + p1.y + p2.y) / 3;
    g.save();
    g.beginPath();
    [p0, p1, p2].forEach(function (p, k) {
      var dx = p.x - cx, dy = p.y - cy, l = Math.sqrt(dx * dx + dy * dy) || 1, x = p.x + dx / l * 0.7, y = p.y + dy / l * 0.7;
      if (k) g.lineTo(x, y); else g.moveTo(x, y);
    });
    g.closePath(); g.clip();
    g.setTransform(a, b, c, d, e, f);
    var su = Math.max(0, Math.floor(Math.min(p0.u, p1.u, p2.u)) - 1), sv = Math.max(0, Math.floor(Math.min(p0.v, p1.v, p2.v)) - 1);
    var eu = Math.min(img.width, Math.ceil(Math.max(p0.u, p1.u, p2.u)) + 1), ev = Math.min(img.height, Math.ceil(Math.max(p0.v, p1.v, p2.v)) + 1);
    if (eu > su && ev > sv) g.drawImage(img, su, sv, eu - su, ev - sv, su, sv, eu - su, ev - sv);
    g.restore();
  }

  window.Warp = { fit: fit, MeshLayer: MeshLayer, ImageLayer: ImageLayer, METHODS: METHODS, exportGeoTiff: exportGeoTiff, exportJpegWorld: exportJpegWorld };
})();
