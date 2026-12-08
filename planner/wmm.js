/* World Magnetic Model WMM2025 (NOAA NCEI / BGS; public domain), epoch 2025.0, valid 2025-2030:
   rows of n, m, g, h, dg/dt, dh/dt. Magnetic declination for bearings. */
(function () {
  'use strict';
  var COF = [1,0,-29351.8,0,12,0,1,1,-1410.8,4545.4,9.7,-21.5,2,0,-2556.6,0,-11.6,0,2,1,2951.1,-3133.6,-5.2,-27.7,2,2,1649.3,-815.1,-8,-12.1,3,0,1361,0,-1.3,0,3,1,-2404.1,-56.6,-4.2,4,3,2,1243.8,237.5,0.4,-0.3,3,3,453.6,-549.5,-15.6,-4.1,4,0,895,0,-1.6,0,4,1,799.5,278.6,-2.4,-1.1,4,2,55.7,-133.9,-6,4.1,4,3,-281.1,212,5.6,1.6,4,4,12.1,-375.6,-7,-4.4,5,0,-233.2,0,0.6,0,5,1,368.9,45.4,1.4,-0.5,5,2,187.2,220.2,0,2.2,5,3,-138.7,-122.9,0.6,0.4,5,4,-142,43,2.2,1.7,5,5,20.9,106.1,0.9,1.9,6,0,64.4,0,-0.2,0,6,1,63.8,-18.4,-0.4,0.3,6,2,76.9,16.8,0.9,-1.6,6,3,-115.7,48.8,1.2,-0.4,6,4,-40.9,-59.8,-0.9,0.9,6,5,14.9,10.9,0.3,0.7,6,6,-60.7,72.7,0.9,0.9,7,0,79.5,0,-0,0,7,1,-77,-48.9,-0.1,0.6,7,2,-8.8,-14.4,-0.1,0.5,7,3,59.3,-1,0.5,-0.8,7,4,15.8,23.4,-0.1,0,7,5,2.5,-7.4,-0.8,-1,7,6,-11.1,-25.1,-0.8,0.6,7,7,14.2,-2.3,0.8,-0.2,8,0,23.2,0,-0.1,0,8,1,10.8,7.1,0.2,-0.2,8,2,-17.5,-12.6,0,0.5,8,3,2,11.4,0.5,-0.4,8,4,-21.7,-9.7,-0.1,0.4,8,5,16.9,12.7,0.3,-0.5,8,6,15,0.7,0.2,-0.6,8,7,-16.8,-5.2,-0,0.3,8,8,0.9,3.9,0.2,0.2,9,0,4.6,0,-0,0,9,1,7.8,-24.8,-0.1,-0.3,9,2,3,12.2,0.1,0.3,9,3,-0.2,8.3,0.3,-0.3,9,4,-2.5,-3.3,-0.3,0.3,9,5,-13.1,-5.2,0,0.2,9,6,2.4,7.2,0.3,-0.1,9,7,8.6,-0.6,-0.1,-0.2,9,8,-8.7,0.8,0.1,0.4,9,9,-12.9,10,-0.1,0.1,10,0,-1.3,0,0.1,0,10,1,-6.4,3.3,0,0,10,2,0.2,0,0.1,-0,10,3,2,2.4,0.1,-0.2,10,4,-1,5.3,-0,0.1,10,5,-0.6,-9.1,-0.3,-0.1,10,6,-0.9,0.4,0,0.1,10,7,1.5,-4.2,-0.1,0,10,8,0.9,-3.8,-0.1,-0.1,10,9,-2.7,0.9,-0,0.2,10,10,-3.9,-9.1,-0,-0,11,0,2.9,0,0,0,11,1,-1.5,0,-0,-0,11,2,-2.5,2.9,0,0.1,11,3,2.4,-0.6,0,-0,11,4,-0.6,0.2,0,0.1,11,5,-0.1,0.5,-0.1,-0,11,6,-0.6,-0.3,0,-0,11,7,-0.1,-1.2,-0,0.1,11,8,1.1,-1.7,-0.1,-0,11,9,-1,-2.9,-0.1,0,11,10,-0.2,-1.8,-0.1,0,11,11,2.6,-2.3,-0.1,0,12,0,-2,0,0,0,12,1,-0.2,-1.3,0,-0,12,2,0.3,0.7,-0,0,12,3,1.2,1,-0,-0.1,12,4,-1.3,-1.4,-0,0.1,12,5,0.6,-0,-0,-0,12,6,0.6,0.6,0.1,-0,12,7,0.5,-0.1,-0,-0,12,8,-0.1,0.8,0,0,12,9,-0.4,0.1,0,-0,12,10,-0.2,-1,-0.1,-0,12,11,-1.3,0.1,-0,0,12,12,-0.7,0.2,-0.1,-0.1];
  var N = 12, c = [], cd = [], k = [], snorm = [], fn = [], fm = [];
  for (var i = 0; i <= N; i++) { c.push(new Array(N + 1).fill(0)); cd.push(new Array(N + 1).fill(0)); k.push(new Array(N + 1).fill(0)); }
  for (var r = 0; r < COF.length; r += 6) {
    var n = COF[r], m = COF[r + 1];
    c[m][n] = COF[r + 2]; cd[m][n] = COF[r + 4];
    if (m !== 0) { c[n][m - 1] = COF[r + 3]; cd[n][m - 1] = COF[r + 5]; }
  }
  // Schmidt semi-normalised to unnormalised (as in NOAA's geomag.c)
  snorm[0] = 1; fm[0] = 0;
  for (n = 1; n <= N; n++) {
    snorm[n] = snorm[n - 1] * (2 * n - 1) / n;
    var j = 2;
    for (m = 0; m <= n; m++) {
      k[m][n] = ((n - 1) * (n - 1) - m * m) / ((2 * n - 1) * (2 * n - 3));
      if (m > 0) {
        var flnmj = (n - m + 1) * j / (n + m);
        snorm[n + m * 13] = snorm[n + (m - 1) * 13] * Math.sqrt(flnmj);
        j = 1;
        c[n][m - 1] *= snorm[n + m * 13]; cd[n][m - 1] *= snorm[n + m * 13];
      }
      c[m][n] *= snorm[n + m * 13]; cd[m][n] *= snorm[n + m * 13];
    }
    fn[n] = n + 1; fm[n] = n;
  }
  k[1][1] = 0;
  var A = 6378.137, B = 6356.7523142, RE = 6371.2, A2 = A * A, B2 = B * B, C2 = A2 - B2, A4 = A2 * A2, B4 = B2 * B2, C4 = A4 - B4;

  /** Magnetic declination in degrees (east positive) at lat, lng (degrees), altitude km, decimal year. */
  function declination(lat, lng, altKm, year) {
    var dt = year - 2025.0, rlat = lat * Math.PI / 180, rlon = lng * Math.PI / 180, alt = altKm || 0;
    var srlon = Math.sin(rlon), srlat = Math.sin(rlat), crlon = Math.cos(rlon), crlat = Math.cos(rlat), srlat2 = srlat * srlat, crlat2 = crlat * crlat;
    var sp = [0, srlon], cp = [1, crlon];
    var q = Math.sqrt(A2 - C2 * srlat2), q1 = alt * q, q2 = Math.pow((q1 + A2) / (q1 + B2), 2);
    var ct = srlat / Math.sqrt(q2 * crlat2 + srlat2), st = Math.sqrt(1 - ct * ct);
    var r2 = alt * alt + 2 * q1 + (A4 - C4 * srlat2) / (q * q), rr = Math.sqrt(r2), d = Math.sqrt(A2 * crlat2 + B2 * srlat2);
    var ca = (alt + d) / rr, sa = C2 * crlat * srlat / (rr * d);
    for (var mm = 2; mm <= N; mm++) { sp[mm] = sp[1] * cp[mm - 1] + cp[1] * sp[mm - 1]; cp[mm] = cp[1] * cp[mm - 1] - sp[1] * sp[mm - 1]; }
    var p = [], dp = [], tc = [];
    for (var a = 0; a <= N; a++) { p.push(new Array(N + 1).fill(0)); dp.push(new Array(N + 1).fill(0)); tc.push(new Array(N + 1).fill(0)); }
    p[0][0] = 1;
    var aor = RE / rr, ar = aor * aor, br = 0, bt = 0, bp = 0, bpp = 0, pp = [1];
    for (var nn = 1; nn <= N; nn++) {
      ar *= aor;
      for (var m2 = 0; m2 <= nn; m2++) {
        if (nn === m2) { p[m2][nn] = st * p[m2 - 1][nn - 1]; dp[m2][nn] = st * dp[m2 - 1][nn - 1] + ct * p[m2 - 1][nn - 1]; }
        else if (nn === 1 && m2 === 0) { p[m2][nn] = ct * p[m2][nn - 1]; dp[m2][nn] = ct * dp[m2][nn - 1] - st * p[m2][nn - 1]; }
        else if (nn > 1 && nn !== m2) {
          if (m2 > nn - 2) { p[m2][nn - 2] = 0; dp[m2][nn - 2] = 0; }
          p[m2][nn] = ct * p[m2][nn - 1] - k[m2][nn] * p[m2][nn - 2];
          dp[m2][nn] = ct * dp[m2][nn - 1] - st * p[m2][nn - 1] - k[m2][nn] * dp[m2][nn - 2];
        }
        tc[m2][nn] = c[m2][nn] + dt * cd[m2][nn];
        if (m2 !== 0) tc[nn][m2 - 1] = c[nn][m2 - 1] + dt * cd[nn][m2 - 1];
        var par = ar * p[m2][nn], t1, t2;
        if (m2 === 0) { t1 = tc[m2][nn] * cp[m2]; t2 = tc[m2][nn] * sp[m2]; }
        else { t1 = tc[m2][nn] * cp[m2] + tc[nn][m2 - 1] * sp[m2]; t2 = tc[m2][nn] * sp[m2] - tc[nn][m2 - 1] * cp[m2]; }
        bt -= ar * t1 * dp[m2][nn];
        bp += fm[m2] * t2 * par;
        br += fn[nn] * t1 * par;
        if (st === 0 && m2 === 1) {
          pp[nn] = nn === 1 ? pp[nn - 1] : ct * pp[nn - 1] - k[m2][nn] * pp[nn - 2];
          bpp += fm[m2] * t2 * ar * pp[nn];
        }
      }
    }
    bp = st === 0 ? bpp : bp / st;
    var bx = -bt * ca - br * sa, by = bp;
    return Math.atan2(by, bx) * 180 / Math.PI;
  }
  function yearNow(d) { d = d || new Date(); var y0 = new Date(d.getFullYear(), 0, 1), y1 = new Date(d.getFullYear() + 1, 0, 1); return d.getFullYear() + (d - y0) / (y1 - y0); }
  window.WMM = { declination: declination, year: yearNow, valid: '2025-2030' };
})();
