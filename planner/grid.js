/* Find a printed coordinate grid on a scanned map and measure its crossings, in the browser.

   1. A colour mask of the grid lines (the colour is picked from the scan).
   2. The two line directions: the angle whose projection histogram is sharpest, plus 90 degrees.
   3. The line spacing (autocorrelation of that histogram) and each line's position.
   4. Each line is traced along its length: the centre of the line colour is measured every few pixels, and a
      robust cubic follows slight bending of the paper.
   5. Crossings: both lines are fitted locally (straight, within about a grid square) and intersected. A crossing
      only counts if both lines are really present on both sides of it.
   Returns crossings with their line numbers (i along family A, j along family B); the caller gives them values. */
(function () {
  'use strict';

  function rgbToHsv(r, g, b) {
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, h = 0;
    if (d) {
      if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
      h *= 60; if (h < 0) h += 360;
    }
    return [h, mx ? d / mx : 0, mx / 255];
  }
  /** Weight 0..1: how much a pixel looks like the grid colour. */
  function weightMap(data, n, target) {
    var t = rgbToHsv(target[0], target[1], target[2]), w = new Float32Array(n);
    var coloured = t[1] > 0.22;
    for (var i = 0; i < n; i++) {
      var r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2], hsv = rgbToHsv(r, g, b), v = 0;
      if (coloured) {
        var dh = Math.abs(hsv[0] - t[0]); if (dh > 180) dh = 360 - dh;
        if (dh < 14 && hsv[1] > t[1] * 0.45 && hsv[2] > 0.3) v = (1 - dh / 14) * Math.min(1, (hsv[1] - t[1] * 0.35) / (t[1] * 0.4));
      } else {
        // black / grey grid lines: dark and unsaturated
        if (hsv[1] < 0.25 && hsv[2] < t[2] + 0.2) v = Math.min(1, (t[2] + 0.25 - hsv[2]) / 0.25);
      }
      w[i] = v > 0 ? v : 0;
    }
    return w;
  }

  var HBUF = null;
  function sharpness(xs, ys, th, sub, ext) {
    // ext: [min, max] of the projection over all angles (the image diagonal), so no per-angle allocation is needed
    var c = Math.cos(th), s = Math.sin(th), len = Math.ceil(ext[1] - ext[0]) + 2, i;
    if (!HBUF || HBUF.length < len) HBUF = new Uint32Array(len);
    HBUF.fill(0, 0, len);
    for (i = 0; i < xs.length; i += sub) HBUF[Math.floor(xs[i] * c + ys[i] * s - ext[0])]++;
    var sc = 0;
    for (i = 0; i < len; i++) sc += HBUF[i] * HBUF[i];
    return sc;
  }
  function histogram(xs, ys, th) {
    var c = Math.cos(th), s = Math.sin(th), min = Infinity, max = -Infinity;
    for (var i = 0; i < xs.length; i++) { var r = xs[i] * c + ys[i] * s; if (r < min) min = r; if (r > max) max = r; }
    var h = new Float32Array(Math.ceil(max - min) + 2);
    for (i = 0; i < xs.length; i++) h[Math.floor(xs[i] * c + ys[i] * s - min)]++;
    var sm = new Float32Array(h.length);
    for (i = 2; i < h.length - 2; i++) sm[i] = (h[i - 2] + h[i - 1] + h[i] + h[i + 1] + h[i + 2]) / 5;
    return { h: sm, min: min };
  }
  /** Line spacing in pixels: the FINEST regular spacing (fundamental) of the histogram, not the strongest one:
      maps often print every 5th line thicker, and those alone would otherwise win. */
  function period(h, minLag, maxLag) {
    var n = h.length, mean = 0, i, lag;
    for (i = 0; i < n; i++) mean += h[i] / n;
    var ac = [], acMax = 0;
    for (lag = minLag; lag <= maxLag + 1; lag++) {
      var s = 0;
      for (i = 0; i + lag < n; i++) s += (h[i] - mean) * (h[i + lag] - mean);
      ac[lag] = s / (n - lag);
      if (lag > minLag + 2 && ac[lag] > acMax) acMax = ac[lag];
    }
    var peaks = [];
    for (lag = minLag + 1; lag <= maxLag; lag++) if (ac[lag] > ac[lag - 1] && ac[lag] >= ac[lag + 1] && ac[lag] > 0) peaks.push(lag);
    if (!peaks.length) return null;
    // smallest lag that is a strong peak and whose multiples are peaks too
    var cand = null;
    for (var q = 0; q < peaks.length && !cand; q++) {
      var L0 = peaks[q];
      if (ac[L0] < acMax * 0.3) continue;
      var ok = 0, tried = 0;
      for (var m = 2; m <= 4 && L0 * m <= maxLag; m++) {
        tried++;
        for (var t = -2; t <= 2; t++) { var lm = Math.round(L0 * m) + t; if (peaks.indexOf(lm) >= 0 && ac[lm] > acMax * 0.25) { ok++; break; } }
      }
      if (!tried || ok >= Math.min(2, tried)) cand = L0;
    }
    if (!cand) { cand = peaks[0]; peaks.forEach(function (p) { if (ac[p] > ac[cand]) cand = p; }); }
    var a = ac[cand - 1], b = ac[cand], c = ac[cand + 1], off = (a - c) / (2 * (a - 2 * b + c)) || 0;
    return cand + Math.max(-0.5, Math.min(0.5, off));
  }
  function polyfit(t, y, deg, keep) {
    var m = deg + 1, N = [], v = [], i, j, k;
    for (i = 0; i < m; i++) { N.push(new Float64Array(m)); v.push(0); }
    var t0 = 0, cnt = 0;
    for (k = 0; k < t.length; k++) if (!keep || keep[k]) { t0 += t[k]; cnt++; }
    t0 /= cnt || 1;
    var sc = 1;
    for (k = 0; k < t.length; k++) if (!keep || keep[k]) sc = Math.max(sc, Math.abs(t[k] - t0));
    for (k = 0; k < t.length; k++) {
      if (keep && !keep[k]) continue;
      var x = (t[k] - t0) / sc, p = [1];
      for (i = 1; i < m; i++) p.push(p[i - 1] * x);
      for (i = 0; i < m; i++) { v[i] += p[i] * y[k]; for (j = 0; j < m; j++) N[i][j] += p[i] * p[j]; }
    }
    // Gaussian elimination
    for (i = 0; i < m; i++) {
      var piv = i;
      for (j = i + 1; j < m; j++) if (Math.abs(N[j][i]) > Math.abs(N[piv][i])) piv = j;
      var tmp = N[i]; N[i] = N[piv]; N[piv] = tmp; var tv = v[i]; v[i] = v[piv]; v[piv] = tv;
      if (Math.abs(N[i][i]) < 1e-12) return null;
      for (j = i + 1; j < m; j++) { var f = N[j][i] / N[i][i]; for (k = i; k < m; k++) N[j][k] -= f * N[i][k]; v[j] -= f * v[i]; }
    }
    var c = new Array(m);
    for (i = m - 1; i >= 0; i--) { var s = v[i]; for (j = i + 1; j < m; j++) s -= N[i][j] * c[j]; c[i] = s / N[i][i]; }
    return function (tt) { var x = (tt - t0) / sc, r = 0, p = 1; for (var q = 0; q < m; q++) { r += c[q] * p; p *= x; } return r; };
  }

  /**
   * detect(source, opts) -> Promise<result>
   * source: ImageBitmap or canvas; opts: { color: [r,g,b], progress(f, text), maxPixels }
   * result: { crossings: [{u, v, a, b}], families: [{theta, spacing, lines}], scale }
   */
  function detect(source, opts) {
    opts = opts || {};
    var progress = opts.progress || function () {};
    var W0 = source.width, H0 = source.height, f = Math.max(1, Math.sqrt(W0 * H0 / (opts.maxPixels || 16e6)));
    var W = Math.round(W0 / f), H = Math.round(H0 / f);
    var tStart = performance.now(), timing = [];
    var step = function (fn) { return new Promise(function (res) { setTimeout(function () { var t = performance.now(); res(fn()); timing.push(Math.round(performance.now() - t)); }, 0); }); };
    var wgt, xs, ys, fams = [];
    return step(function () {
      progress(0.05, 'Reading the scan');
      var c = document.createElement('canvas'); c.width = W; c.height = H;
      var g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(source, 0, 0, W, H);
      var data = g.getImageData(0, 0, W, H).data;
      wgt = weightMap(data, W * H, opts.color);
      var cnt = 0; for (var i = 0; i < wgt.length; i++) if (wgt[i] > 0.35) cnt++;
      xs = new Float32Array(cnt); ys = new Float32Array(cnt);
      for (i = 0, cnt = 0; i < wgt.length; i++) if (wgt[i] > 0.35) { xs[cnt] = i % W; ys[cnt] = (i / W) | 0; cnt++; }
      if (cnt < 2000) throw new Error('hardly any pixels of the grid colour were found; pick the colour on a grid line again');
      if (cnt > W * H * 0.2) throw new Error('a fifth of the map has the picked colour, so it cannot be the grid lines; pick the colour right on a grid line');
    }).then(function () {
      return step(function () {
        progress(0.2, 'Finding the line directions');
        var sub = Math.max(1, Math.floor(xs.length / 250000)), best = null, diag = Math.hypot(W, H), ext = [-diag - 2, diag + 2];
        for (var d = 0; d < 180; d += 0.5) { var sc = sharpness(xs, ys, d * Math.PI / 180, sub, ext); if (!best || sc > best[1]) best = [d, sc]; }
        var refine = function (d0) {
          var b = null, sub2 = Math.max(1, Math.floor(xs.length / 800000));
          for (var d = d0 - 0.6; d <= d0 + 0.6001; d += 0.05) { var sc = sharpness(xs, ys, d * Math.PI / 180, sub2, ext); if (!b || sc > b[1]) b = [d, sc]; }
          return b[0];
        };
        var a1 = refine(best[0]), a2 = refine((best[0] + 90) % 180);
        fams = [{ theta: a1 }, { theta: a2 }];
      });
    }).then(function () {
      return step(function () {
        progress(0.35, 'Measuring the line spacing');
        fams.forEach(function (F) {
          var th = F.theta * Math.PI / 180, hg = histogram(xs, ys, th);
          F.n = [Math.cos(th), Math.sin(th)]; F.d = [-Math.sin(th), Math.cos(th)];
          F.spacing = period(hg.h, 8, Math.min(900, Math.floor(hg.h.length / 4)));
          if (!F.spacing) throw new Error('no regular grid spacing found');
          // lattice phase from the histogram peaks
          var sp = F.spacing, peaks = [], hmax = 0, i;
          for (i = 0; i < hg.h.length; i++) hmax = Math.max(hmax, hg.h[i]);
          var r = Math.max(2, Math.floor(sp * 0.3));
          for (i = r; i < hg.h.length - r; i++) {
            var v = hg.h[i], ok = v > hmax * 0.12;
            for (var k = i - r; ok && k <= i + r; k++) if (hg.h[k] > v) ok = false;
            if (ok) peaks.push(i + hg.min);
          }
          if (peaks.length < 3) throw new Error('too few grid lines found');
          var phases = peaks.map(function (p) { var q = (p - peaks[0]) / sp; return p - sp * Math.round(q); }).sort(function (a, b) { return a - b; });
          F.a = phases[Math.floor(phases.length / 2)];
          var corners = [[0, 0], [W, 0], [0, H], [W, H]];
          var rr = corners.map(function (c) { return c[0] * F.n[0] + c[1] * F.n[1]; }), tt = corners.map(function (c) { return c[0] * F.d[0] + c[1] * F.d[1]; });
          F.kmin = Math.floor((Math.min.apply(null, rr) - F.a) / sp); F.kmax = Math.ceil((Math.max.apply(null, rr) - F.a) / sp);
          F.tmin = Math.min.apply(null, tt); F.tmax = Math.max.apply(null, tt);
        });
        if (Math.abs(fams[0].spacing - fams[1].spacing) / Math.max(fams[0].spacing, fams[1].spacing) > 0.25)
          throw new Error('the two line directions have different spacings (' + fams[0].spacing.toFixed(0) + ' and ' + fams[1].spacing.toFixed(0) + ' px)');
      });
    }).then(function () {
      // trace every line of both families
      var famIndex = 0;
      function traceFamily(F) {
        var sp = F.spacing, n = F.n, d = F.d, seg = Math.max(4, sp / 6), half = seg / 2;
        var win0 = Math.max(4, sp * 0.08), win1 = Math.max(2.5, sp * 0.03), sdMax = Math.max(1.6, sp * 0.015);
        F.lines = {};
        for (var k = F.kmin; k <= F.kmax; k++) {
          var rho0 = F.a + sp * k, pred = function () { return rho0; }, samples = [];
          for (var pass = 0; pass < 2; pass++) {
            var win = pass ? win1 : win0;
            samples = [];
            for (var t = F.tmin; t < F.tmax; t += seg) {
              var rp = pred(t), cx = n[0] * rp + d[0] * t, cy = n[1] * rp + d[1] * t;
              if (cx < 3 || cy < 3 || cx > W - 3 || cy > H - 3) continue;
              var R = Math.ceil(Math.hypot(half, win)) + 1;
              var x0 = Math.max(0, Math.floor(cx - R)), x1 = Math.min(W - 1, Math.ceil(cx + R)), y0 = Math.max(0, Math.floor(cy - R)), y1 = Math.min(H - 1, Math.ceil(cy + R));
              var sw = 0, sr = 0, srr = 0;
              for (var y = y0; y <= y1; y++) for (var x = x0; x <= x1; x++) {
                var wv = wgt[y * W + x]; if (!wv) continue;
                var rho = x * n[0] + y * n[1], tl = x * d[0] + y * d[1];
                if (Math.abs(tl - t) > half || Math.abs(rho - rp) > win) continue;
                sw += wv; sr += wv * rho; srr += wv * rho * rho;
              }
              if (sw < seg * 0.45) continue;                      // too little line colour along this stretch
              var mu = sr / sw, sd = Math.sqrt(Math.max(0, srr / sw - mu * mu));
              if (sd > sdMax) continue;                            // not a clean thin line (text, rivers, fills)
              samples.push([t, mu]);
            }
            if (samples.length < 8) break;
            var T = samples.map(function (s) { return s[0]; }), Y = samples.map(function (s) { return s[1]; }), keep = samples.map(function () { return true; }), fit = null;
            for (var it = 0; it < 5; it++) {
              fit = polyfit(T, Y, 3, keep); if (!fit) break;
              var res = Y.map(function (yv, q) { return yv - fit(T[q]); });
              var absr = res.filter(function (_, q) { return keep[q]; }).map(Math.abs).sort(function (a, b) { return a - b; });
              var mad = absr[Math.floor(absr.length / 2)] + 0.15;
              keep = res.map(function (rv) { return Math.abs(rv) < Math.max(1.0, 4 * mad); });
            }
            if (!fit) break;
            pred = fit;
            samples = samples.filter(function (_, q) { return keep[q]; });
          }
          if (samples.length >= 8) F.lines[k] = samples;
        }
      }
      return step(function () { progress(0.5, 'Tracing the lines (1 of 2)'); traceFamily(fams[0]); })
        .then(function () { return step(function () { progress(0.72, 'Tracing the lines (2 of 2)'); traceFamily(fams[1]); }); });
    }).then(function () {
      return step(function () {
        progress(0.9, 'Measuring the crossings');
        var A = fams[0], B = fams[1], out = [];
        function localLine(F, k, p) {
          var S = F.lines[k]; if (!S) return null;
          var t0 = p[0] * F.d[0] + p[1] * F.d[1], half = F.spacing * 1.4, sel = [], below = 0, above = 0;
          for (var i = 0; i < S.length; i++) if (Math.abs(S[i][0] - t0) <= half) { sel.push(S[i]); if (S[i][0] < t0) below++; else above++; }
          if (below < 3 || above < 3) return null;                   // the line must really be there on both sides
          var T = sel.map(function (s) { return s[0]; }), Y = sel.map(function (s) { return s[1]; }), keep = null, lf;
          for (var it = 0; it < 3; it++) {
            lf = polyfit(T, Y, 1, keep); if (!lf) return null;
            var res = Y.map(function (y, q) { return y - lf(T[q]); }), sd = 0, cnt = 0;
            res.forEach(function (r, q) { if (!keep || keep[q]) { sd += r * r; cnt++; } });
            sd = Math.sqrt(sd / cnt);
            keep = res.map(function (r) { return Math.abs(r) < Math.max(0.8, 3 * sd); });
          }
          // rho = alpha + beta * t  ->  (n - beta d) . p = alpha
          var beta = lf(1) - lf(0), alpha = lf(0);
          return [F.n[0] - beta * F.d[0], F.n[1] - beta * F.d[1], alpha];
        }
        Object.keys(A.lines).forEach(function (ka) {
          Object.keys(B.lines).forEach(function (kb) {
            var ra = A.a + A.spacing * ka, rb = B.a + B.spacing * kb, det = A.n[0] * B.n[1] - A.n[1] * B.n[0];
            var p = [(ra * B.n[1] - rb * A.n[1]) / det, (A.n[0] * rb - B.n[0] * ra) / det];
            if (p[0] < 0 || p[1] < 0 || p[0] > W || p[1] > H) return;
            var la = localLine(A, +ka, p), lb = localLine(B, +kb, p);
            if (!la || !lb) return;
            var dd = la[0] * lb[1] - la[1] * lb[0];
            if (!dd) return;
            var x = (la[2] * lb[1] - lb[2] * la[1]) / dd, y = (la[0] * lb[2] - lb[0] * la[2]) / dd;
            if (Math.hypot(x - p[0], y - p[1]) > A.spacing * 0.4) return;
            out.push({ a: +ka, b: +kb, x: x, y: y });
          });
        });
        // working pixels -> original pixels (pixel centres)
        out.forEach(function (o) { o.u = (o.x + 0.5) * f; o.v = (o.y + 0.5) * f; delete o.x; delete o.y; });
        progress(1, 'Done');
        if (window.console && (opts.debug || window.__gridDebug)) console.log('grid timing (ms per step):', timing.join(', '), 'total', Math.round(performance.now() - tStart));
        return { crossings: out, timing: timing, families: fams.map(function (F) { return { theta: F.theta, spacing: F.spacing * f, n: F.n, d: F.d }; }), scale: f };
      });
    });
  }

  window.Grid = { detect: detect };
})();
