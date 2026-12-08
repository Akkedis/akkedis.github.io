/* Coordinates: UTM and MGRS (WGS84) to and from latitude/longitude, and parsing of anything a person might paste.
   Plain browser JS. Exposes window.Coords. */
(function () {
  'use strict';
  var a = 6378137, f = 1 / 298.257223563, k0 = 0.9996;
  var e2 = f * (2 - f), ep2 = e2 / (1 - e2);
  var BANDS = 'CDEFGHJKLMNPQRSTUVWXX';      // 8 degree latitude bands from 80S (X is 12 degrees)
  function rad(d) { return d * Math.PI / 180; }
  function deg(r) { return r * 180 / Math.PI; }

  function zoneOf(lat, lng) {
    var z = Math.floor((lng + 180) / 6) + 1;
    if (lat >= 56 && lat < 64 && lng >= 3 && lng < 12) z = 32;           // Norway
    if (lat >= 72 && lat < 84) {                                          // Svalbard
      if (lng >= 0 && lng < 9) z = 31; else if (lng >= 9 && lng < 21) z = 33; else if (lng >= 21 && lng < 33) z = 35; else if (lng >= 33 && lng < 42) z = 37;
    }
    return z;
  }
  function bandOf(lat) { return lat < -80 || lat > 84 ? null : BANDS.charAt(Math.floor((lat + 80) / 8)); }

  /** Latitude/longitude to UTM: { zone, band, south, E, N }. */
  function toUTM(lat, lng, forceZone) {
    var z = forceZone || zoneOf(lat, lng), lon0 = rad((z - 1) * 6 - 180 + 3);
    var phi = rad(lat), lam = rad(lng);
    var N = a / Math.sqrt(1 - e2 * Math.sin(phi) * Math.sin(phi)), T = Math.tan(phi) * Math.tan(phi), C = ep2 * Math.cos(phi) * Math.cos(phi);
    var A = Math.cos(phi) * (lam - lon0);
    var M = a * ((1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 * e2 * e2 / 256) * phi - (3 * e2 / 8 + 3 * e2 * e2 / 32 + 45 * e2 * e2 * e2 / 1024) * Math.sin(2 * phi) +
      (15 * e2 * e2 / 256 + 45 * e2 * e2 * e2 / 1024) * Math.sin(4 * phi) - (35 * e2 * e2 * e2 / 3072) * Math.sin(6 * phi));
    var E = k0 * N * (A + (1 - T + C) * A * A * A / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * Math.pow(A, 5) / 120) + 500000;
    var Nn = k0 * (M + N * Math.tan(phi) * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4) / 24 + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * Math.pow(A, 6) / 720));
    if (lat < 0) Nn += 10000000;
    return { zone: z, band: bandOf(lat), south: lat < 0, E: E, N: Nn };
  }
  /** UTM to [lat, lng]. */
  function fromUTM(zone, south, E, N) {
    var x = E - 500000, y = south ? N - 10000000 : N, lon0 = rad((zone - 1) * 6 - 180 + 3);
    var M = y / k0, mu = M / (a * (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 * e2 * e2 / 256));
    var e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
    var phi1 = mu + (3 * e1 / 2 - 27 * e1 * e1 * e1 / 32) * Math.sin(2 * mu) + (21 * e1 * e1 / 16 - 55 * e1 * e1 * e1 * e1 / 32) * Math.sin(4 * mu) +
      (151 * e1 * e1 * e1 / 96) * Math.sin(6 * mu) + (1097 * e1 * e1 * e1 * e1 / 512) * Math.sin(8 * mu);
    var s1 = Math.sin(phi1), c1 = Math.cos(phi1), t1 = Math.tan(phi1);
    var N1 = a / Math.sqrt(1 - e2 * s1 * s1), T1 = t1 * t1, C1 = ep2 * c1 * c1, R1 = a * (1 - e2) / Math.pow(1 - e2 * s1 * s1, 1.5), D = x / (N1 * k0);
    var phi = phi1 - (N1 * t1 / R1) * (D * D / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * Math.pow(D, 4) / 24 +
      (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * Math.pow(D, 6) / 720);
    var lam = lon0 + (D - (1 + 2 * T1 + C1) * D * D * D / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * Math.pow(D, 5) / 120) / c1;
    return [deg(phi), deg(lam)];
  }

  // ---- MGRS (military grid reference): zone + band + 100 km square letters + easting/northing ----
  var SET_E = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'];
  var ROW = 'ABCDEFGHJKLMNPQRSTUV';
  function toMGRS(lat, lng, digits) {
    digits = digits || 5;
    var u = toUTM(lat, lng);
    if (!u.band) return null;
    var setE = SET_E[(u.zone - 1) % 3], col = setE.charAt(Math.floor(u.E / 100000) - 1);
    var rowOff = (u.zone % 2 === 0) ? 5 : 0, row = ROW.charAt((Math.floor(u.N / 100000) + rowOff) % 20);
    var div = Math.pow(10, 5 - digits);
    var e = String(Math.floor((u.E % 100000) / div)), n = String(Math.floor((u.N % 100000) / div));
    while (e.length < digits) e = '0' + e; while (n.length < digits) n = '0' + n;
    return u.zone + u.band + ' ' + col + row + ' ' + e + ' ' + n;
  }
  function fromMGRS(zone, band, col, row, e, n) {
    var setE = SET_E[(zone - 1) % 3], ci = setE.indexOf(col);
    if (ci < 0) return null;
    var E = (ci + 1) * 100000 + e;
    var rowOff = (zone % 2 === 0) ? 5 : 0, ri = (ROW.indexOf(row) - rowOff + 20) % 20;
    if (ROW.indexOf(row) < 0) return null;
    var bi = BANDS.indexOf(band); if (bi < 0) return null;
    var south = band < 'N', latMin = -80 + bi * 8;
    // northing of the band's southern edge, then pick the 2000 km cycle that lands in the band
    var minN = toUTM(latMin, (zone - 1) * 6 - 180 + 3).N;
    var N = ri * 100000 + n;
    while (N < minN - 100000) N += 2000000;
    return fromUTM(zone, south, E, N);
  }

  /** Parse UTM ("34H 312345 6245678", "34 J 312345E 6245678N", "UTM 34S ...") or MGRS ("34H BH 12345 67890"). */
  function parseGrid(text) {
    var s = text.trim().toUpperCase().replace(/^UTM\s*/, '').replace(/[,;]/g, ' ').replace(/\s+/g, ' ');
    var m = /^(\d{1,2}) ?([C-HJ-NP-X]) ?([A-HJ-NP-Z])([A-HJ-NP-V]) ?(\d+) ?(\d+)?$/.exec(s);
    if (m) {
      var e = m[5], n = m[6];
      if (!n) { if (e.length % 2) return null; n = e.slice(e.length / 2); e = e.slice(0, e.length / 2); }
      if (e.length !== n.length || e.length > 5) return null;
      var mul = Math.pow(10, 5 - e.length);
      return fromMGRS(+m[1], m[2], m[3], m[4], (+e + 0.5) * mul - (mul === 1 ? 0.5 : 0), (+n + 0.5) * mul - (mul === 1 ? 0.5 : 0));
    }
    m = /^(\d{1,2}) ?([C-HJ-NP-X]|NORTH|SOUTH|N|S)? (\d{5,7}(?:\.\d+)?) ?E? (\d{6,8}(?:\.\d+)?) ?N?$/.exec(s);
    if (m) {
      var zone = +m[1], b = m[2] || '', south;
      if (b === 'SOUTH') south = true; else if (b === 'NORTH') south = false;
      else if (b.length === 1 && b !== 'N' && b !== 'S') south = b < 'N';
      else south = b === 'S' ? true : +m[4] > 5000000 && zone >= 33 && zone <= 37 ? true : b !== 'N' && +m[4] > 5500000;   // southern Africa default
      if (zone < 1 || zone > 60) return null;
      return fromUTM(zone, south, +m[3], +m[4]);
    }
    return null;
  }
  /** Anything: decimal degrees, degrees-minutes-seconds, UTM, MGRS, a Google Maps or OSM link. Returns [lat, lng] or null. */
  function parse(text) {
    if (!text) return null;
    var t = String(text).trim();
    var link = /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(t) || /[?&](?:q|query|mlat)=(-?\d+\.\d+)(?:,|&mlon=)(-?\d+\.\d+)/.exec(t) || /#map=\d+\/(-?\d+\.\d+)\/(-?\d+\.\d+)/.exec(t);
    if (link) return [+link[1], +link[2]];
    var g = parseGrid(t);
    if (g && isFinite(g[0]) && isFinite(g[1])) return g;
    return window.Planner && Planner.parseCoord ? Planner.parseCoord(t) : null;
  }
  function fmtUTM(lat, lng) {
    var u = toUTM(lat, lng);
    return u.zone + u.band + ' ' + Math.round(u.E) + ' ' + Math.round(u.N);
  }
  /** South African Lo grid (Hartebeesthoek94, Gauss conform): central meridian the nearest odd degree, scale 1, no false origin;
      Y positive westwards, X positive southwards (as printed on NGI maps). */
  function toLo(lat, lng, lo) {
    lo = lo || 2 * Math.round((lng - 1) / 2) + 1;
    var phi = rad(lat), lam = rad(lng), lon0 = rad(lo);
    var N = a / Math.sqrt(1 - e2 * Math.sin(phi) * Math.sin(phi)), T = Math.tan(phi) * Math.tan(phi), C = ep2 * Math.cos(phi) * Math.cos(phi), A = Math.cos(phi) * (lam - lon0);
    var M = a * ((1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 * e2 * e2 / 256) * phi - (3 * e2 / 8 + 3 * e2 * e2 / 32 + 45 * e2 * e2 * e2 / 1024) * Math.sin(2 * phi) +
      (15 * e2 * e2 / 256 + 45 * e2 * e2 * e2 / 1024) * Math.sin(4 * phi) - (35 * e2 * e2 * e2 / 3072) * Math.sin(6 * phi));
    var E = N * (A + (1 - T + C) * A * A * A / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * Math.pow(A, 5) / 120);
    var Nn = M + N * Math.tan(phi) * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4) / 24 + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * Math.pow(A, 6) / 720);
    return { lo: lo, Y: -E, X: -Nn };
  }
  function fmtLo(lat, lng) { var l = toLo(lat, lng); return 'Lo' + l.lo + ' Y ' + Math.round(l.Y) + ' X ' + Math.round(l.X); }
  window.Coords = { toUTM: toUTM, fromUTM: fromUTM, toMGRS: toMGRS, fromMGRS: fromMGRS, parse: parse, parseGrid: parseGrid, fmtUTM: fmtUTM, toLo: toLo, fmtLo: fmtLo };

  // right-click menu: copy in other formats
  if (window.Planner && Planner.menuItems) Planner.menuItems.push(function (ll) {
    var lat = ll.lat, lng = ll.lng, u = fmtUTM(lat, lng), g = toMGRS(lat, lng), items = [
      { label: 'Copy UTM ' + u, icon: '📋', action: function () { Planner.util.copyText(u); } },
      { label: 'Copy MGRS ' + g, icon: '📋', action: function () { Planner.util.copyText(g); } }];
    if (lat < -21 && lat > -35.5 && lng > 15 && lng < 33.5) { var lo = fmtLo(lat, lng); items.push({ label: 'Copy ' + lo + ' (SA Lo grid)', icon: '📋', action: function () { Planner.util.copyText(lo); } }); }
    if (window.WMM) { var dec = WMM.declination(lat, lng, 0, WMM.year()); items.push({ label: 'Magnetic declination ' + Math.abs(dec).toFixed(1) + '° ' + (dec < 0 ? 'W' : 'E') + ' (copy)', icon: '🧭', action: function () { Planner.util.copyText(dec.toFixed(1) + '°'); } }); }
    return items;
  });
})();
