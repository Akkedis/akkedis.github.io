/* Georeferenced raster maps (GeoTIFF, or JPEG/PNG/TIFF with a world file) shown as a Leaflet layer.
   Everything happens in the browser; files are never uploaded.

   JPEG-compressed TIFFs (the usual for scanned/digital maps, e.g. Slingsby) are decoded tile by tile with
   the browser's own JPEG decoder, so only the part of the map in view is decoded. Other TIFF compressions
   fall back to geotiff.js. Projected coordinate systems (UTM, Lo, Web Mercator) go through proj4. */
(function () {
  'use strict';

  var GEOTIFF_JS = 'https://cdn.jsdelivr.net/npm/geotiff@2.1.3/dist-browser/geotiff.js';
  var PROJ4_JS = 'https://cdn.jsdelivr.net/npm/proj4@2.12.1/dist/proj4.js';
  var scriptPromises = {};
  function loadScript(src) {
    if (!scriptPromises[src]) scriptPromises[src] = new Promise(function (resolve, reject) {
      var s = document.createElement('script'); s.src = src; s.onload = resolve;
      s.onerror = function () { reject(new Error('could not load ' + src)); };
      document.head.appendChild(s);
    });
    return scriptPromises[src];
  }

  // ---------------------------------------------------------------- coordinate systems
  var WGS84_GEOG = { 4326: 1, 4148: 1, 4030: 1, 4019: 1, 4258: 1, 4283: 1 };   // WGS84-compatible within ~1 m
  function crsDef(code) {
    code = +code;
    if (code >= 32701 && code <= 32760) return '+proj=utm +zone=' + (code - 32700) + ' +south +datum=WGS84 +units=m +no_defs';
    if (code >= 32601 && code <= 32660) return '+proj=utm +zone=' + (code - 32600) + ' +datum=WGS84 +units=m +no_defs';
    if (code >= 2046 && code <= 2055)   // Hartebeesthoek94 / Lo15..Lo33 (south-orientated)
      return '+proj=tmerc +lat_0=0 +lon_0=' + (15 + 2 * (code - 2046)) + ' +k=1 +x_0=0 +y_0=0 +axis=wsu +ellps=WGS84 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs';
    if (code === 3857 || code === 900913 || code === 3785) return '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +no_defs';
    return null;
  }
  /** Returns { toCrs(lat,lng)->[x,y], name } or throws with a readable message. */
  function makeCrs(info) {
    if (info.geographic) {
      if (info.code && !WGS84_GEOG[info.code] && info.code !== 32767)
        throw new Error('the map uses datum EPSG:' + info.code + ', which is not supported (only WGS84 / Hartebeesthoek94)');
      return Promise.resolve({ name: 'WGS84 lat/long', toCrs: function (lat, lng) { return [lng, lat]; } });
    }
    var def = info.proj4 || crsDef(info.code);
    if (!def) return Promise.reject(new Error('coordinate system ' + (info.code ? 'EPSG:' + info.code : '"' + (info.label || '?') + '"') + ' is not supported'));
    return loadScript(PROJ4_JS).then(function () {
      var tr = proj4('EPSG:4326', def);
      return { name: info.label || ('EPSG:' + info.code), toCrs: function (lat, lng) { return tr.forward([lng, lat]); } };
    });
  }
  /** Very small WKT reader for .prj / .aux.xml files: WGS84 geographic, UTM and Lo. */
  function crsFromWkt(wkt) {
    if (!wkt) return null;
    var w = wkt.replace(/\s+/g, ' ');
    var epsg = /AUTHORITY\["EPSG","(\d+)"\]\]\s*$/.exec(w.trim()) || /ID\["EPSG",(\d+)\]\]\s*$/.exec(w.trim());
    if (!/PROJCS|PROJCRS/.test(w)) {
      if (/Cape|Clarke_1880|Clarke 1880/i.test(w)) return { geographic: true, code: 4222, label: 'Cape datum' };
      return { geographic: true, code: 4326, label: 'WGS84 lat/long' };
    }
    if (epsg && crsDef(epsg[1])) return { geographic: false, code: +epsg[1], label: 'EPSG:' + epsg[1] };
    if (/Cape|Clarke_1880|Clarke 1880/i.test(w)) return { geographic: false, code: 0, label: 'Cape datum (not supported)' };
    var utm = /UTM[ _]zone[ _](\d+)([NS])/i.exec(w);
    if (utm) return { geographic: false, code: (utm[2].toUpperCase() === 'S' ? 32700 : 32600) + +utm[1], label: 'UTM ' + utm[1] + utm[2] };
    var lo = /\bLo[ _]?(\d\d)\b/i.exec(w);
    if (lo) return { geographic: false, code: 2046 + (+lo[1] - 15) / 2, label: 'Lo' + lo[1] };
    if (/Mercator_Auxiliary_Sphere|Pseudo-Mercator|Popular Visualisation/i.test(w)) return { geographic: false, code: 3857, label: 'Web Mercator' };
    return { geographic: false, code: 0, label: 'unrecognised projection' };
  }

  // ---------------------------------------------------------------- TIFF parsing
  var TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8, 17: 8, 18: 8 };
  function readBytes(blob, off, len) { return blob.slice(off, off + len).arrayBuffer().then(function (b) { return new DataView(b); }); }
  function readValues(dv, pos, type, count, le) {
    var out = [], i;
    for (i = 0; i < count; i++) {
      var p = pos + i * TYPE_SIZE[type];
      switch (type) {
        case 1: case 2: case 7: out.push(dv.getUint8(p)); break;
        case 6: out.push(dv.getInt8(p)); break;
        case 3: out.push(dv.getUint16(p, le)); break;
        case 8: out.push(dv.getInt16(p, le)); break;
        case 4: out.push(dv.getUint32(p, le)); break;
        case 9: out.push(dv.getInt32(p, le)); break;
        case 5: out.push(dv.getUint32(p, le) / dv.getUint32(p + 4, le)); break;
        case 10: out.push(dv.getInt32(p, le) / dv.getInt32(p + 4, le)); break;
        case 11: out.push(dv.getFloat32(p, le)); break;
        case 12: out.push(dv.getFloat64(p, le)); break;
        case 16: out.push(Number(dv.getBigUint64(p, le))); break;
        case 17: out.push(Number(dv.getBigInt64(p, le))); break;
        case 18: out.push(Number(dv.getBigUint64(p, le))); break;
      }
    }
    return out;
  }
  /** Reads the first IFD's tags (values read eagerly; large arrays come from a second read). */
  function parseTiff(blob) {
    return readBytes(blob, 0, 16).then(function (h) {
      var le = h.getUint16(0) === 0x4949;
      if (!le && h.getUint16(0) !== 0x4D4D) throw new Error('not a TIFF file');
      var big = h.getUint16(2, le) === 43;
      var ifdOff = big ? Number(h.getBigUint64(8, le)) : h.getUint32(4, le);
      var entrySize = big ? 20 : 12, countSize = big ? 8 : 2;
      return readBytes(blob, ifdOff, countSize).then(function (c) {
        var n = big ? Number(c.getBigUint64(0, le)) : c.getUint16(0, le);
        return readBytes(blob, ifdOff + countSize, n * entrySize).then(function (dv) {
          var tags = {}, pending = [];
          for (var i = 0; i < n; i++) {
            var p = i * entrySize, code = dv.getUint16(p, le), type = dv.getUint16(p + 2, le);
            var count = big ? Number(dv.getBigUint64(p + 4, le)) : dv.getUint32(p + 4, le);
            var size = (TYPE_SIZE[type] || 1) * count, inline = size <= (big ? 8 : 4), vpos = p + (big ? 12 : 8);
            if (!TYPE_SIZE[type]) continue;
            if (inline) tags[code] = readValues(dv, vpos, type, count, le);
            else {
              var off = big ? Number(dv.getBigUint64(vpos, le)) : dv.getUint32(vpos, le);
              pending.push(readBytes(blob, off, size).then((function (code, type, count) {
                return function (v) { tags[code] = readValues(v, 0, type, count, le); };
              })(code, type, count)));
            }
          }
          return Promise.all(pending).then(function () {
            if (tags[34737]) tags[34737] = String.fromCharCode.apply(null, tags[34737]);
            if (tags[42112]) tags[42112] = new TextDecoder().decode(new Uint8Array(tags[42112]));
            return tags;
          });
        });
      });
    });
  }
  function geoKeys(tags) {
    var d = tags[34735], keys = {};
    if (!d) return keys;
    for (var i = 4; i + 3 < d.length; i += 4) {
      var id = d[i], loc = d[i + 1], cnt = d[i + 2], off = d[i + 3];
      if (loc === 0) keys[id] = off;
      else if (loc === 34736 && tags[34736]) keys[id] = cnt === 1 ? tags[34736][off] : tags[34736].slice(off, off + cnt);
      else if (loc === 34737 && tags[34737]) keys[id] = tags[34737].substr(off, cnt).replace(/\|$/, '');
    }
    return keys;
  }
  /** Pixel-corner affine (u,v) -> (X,Y) from GeoTIFF tags: [a,b,c,d,e,f] with X=a*u+b*v+c, Y=d*u+e*v+f. */
  function affineFromTags(tags, keys) {
    var half = keys[1025] === 2 ? -0.5 : 0;   // RasterPixelIsPoint: tie point refers to the pixel centre
    var m = tags[34264];
    if (m && m.length >= 16) return [m[0], m[1], m[3] + (m[0] + m[1]) * half, m[4], m[5], m[7] + (m[4] + m[5]) * half];
    var s = tags[33550], t = tags[33922];
    if (s && t && t.length >= 6) {
      var I = t[0] + (-half), J = t[1] + (-half);   // shift so (u,v) are pixel-corner coordinates
      return [s[0], 0, t[3] - I * s[0], 0, -s[1], t[4] + J * s[1]];
    }
    return null;
  }
  function crsFromKeys(keys) {
    if (keys[1024] === 2 || (!keys[1024] && keys[2048])) return { geographic: true, code: keys[2048] || 4326, label: 'lat/long' };
    if (keys[3072] && keys[3072] !== 32767) return { geographic: false, code: keys[3072], label: 'EPSG:' + keys[3072] };
    var cit = keys[1026] || keys[3073] || '';
    var w = crsFromWkt('PROJCS["' + cit + '"]');
    return w && w.code ? w : { geographic: false, code: 0, label: cit || 'user-defined projection' };
  }
  function auxXml(text) {
    if (!text) return {};
    var gt = /<GeoTransform>([^<]+)<\/GeoTransform>/.exec(text), srs = /<SRS[^>]*>([^<]+)<\/SRS>/.exec(text);
    var out = {};
    if (gt) { var g = gt[1].split(',').map(Number); out.affine = [g[1], g[2], g[0], g[4], g[5], g[3]]; }
    if (srs) out.crs = crsFromWkt(srs[1].replace(/&quot;/g, '"'));
    return out;
  }
  function worldFile(text) {
    var v = text.trim().split(/\s+/).map(Number);
    if (v.length < 6 || v.some(isNaN)) return null;
    // A D B E C F ; C,F are the centre of the top-left pixel
    return [v[0], v[2], v[4] - 0.5 * v[0] - 0.5 * v[2], v[1], v[3], v[5] - 0.5 * v[1] - 0.5 * v[3]];
  }

  // ---------------------------------------------------------------- pixel sources
  var BLOCK_CACHE_MAX = 900;
  function lruCache(max, onEvict) {
    var map = new Map();
    return {
      get: function (k) { var v = map.get(k); if (v !== undefined) { map.delete(k); map.set(k, v); } return v; },
      set: function (k, v) { map.set(k, v); while (map.size > max) { var f = map.keys().next().value; onEvict(map.get(f)); map.delete(f); } }
    };
  }

  /** JPEG-in-TIFF, decoded per block by the browser. */
  function jpegTiffSource(blob, tags) {
    var tiled = !!tags[322];
    var bw = tiled ? tags[322][0] : tags[256][0], bh = tiled ? tags[323][0] : (tags[278] ? tags[278][0] : tags[257][0]);
    var offs = tiled ? tags[324] : tags[273], cnts = tiled ? tags[325] : tags[279];
    var tables = tags[347] ? new Uint8Array(tags[347]) : null;
    var W = tags[256][0], H = tags[257][0], across = Math.ceil(W / bw);
    var cache = lruCache(BLOCK_CACHE_MAX, function (b) { if (b && b.close) b.close(); });
    var inflight = {};
    function block(i) {
      var c = cache.get(i);
      if (c) return Promise.resolve(c);
      if (inflight[i]) return inflight[i];
      if (!cnts[i]) return Promise.resolve(null);
      inflight[i] = blob.slice(offs[i], offs[i] + cnts[i]).arrayBuffer().then(function (buf) {
        var data = new Uint8Array(buf), parts;
        // splice the shared tables (without their EOI) in front of the block (without its SOI)
        if (tables && tables.length > 4) parts = [tables.subarray(0, tables.length - 2), data.subarray(2)];
        else parts = [data];
        return createImageBitmap(new Blob(parts, { type: 'image/jpeg' }));
      }).then(function (bmp) { delete inflight[i]; cache.set(i, bmp); return bmp; },
              function () { delete inflight[i]; return null; });
      return inflight[i];
    }
    return {
      w: W, h: H,
      /** Draw source pixels [u0,u1)x[v0,v1) at full resolution onto a new canvas. */
      window: function (u0, v0, u1, v1) {
        u0 = Math.max(0, Math.floor(u0)); v0 = Math.max(0, Math.floor(v0));
        u1 = Math.min(W, Math.ceil(u1)); v1 = Math.min(H, Math.ceil(v1));
        var cv = document.createElement('canvas'); cv.width = Math.max(1, u1 - u0); cv.height = Math.max(1, v1 - v0);
        var g = cv.getContext('2d'), jobs = [];
        for (var by = Math.floor(v0 / bh); by * bh < v1; by++)
          for (var bx = Math.floor(u0 / bw); bx * bw < u1; bx++)
            jobs.push((function (bx, by) {
              return block(by * across + bx).then(function (bmp) { if (bmp) g.drawImage(bmp, bx * bw - u0, by * bh - v0); });
            })(bx, by));
        return Promise.all(jobs).then(function () { return { canvas: cv, ox: u0, oy: v0, k: 1 }; });
      },
      /** Decode every block once, drawing them scaled into overview canvases. */
      overviews: function (factors, progress) {
        var down = Math.ceil(H / bh), total = across * down, done = 0, next = 0;
        var ovs = factors.map(function (f) {
          var c = document.createElement('canvas'); c.width = Math.ceil(W / f); c.height = Math.ceil(H / f);
          var g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
          return { f: f, canvas: c, g: g };
        });
        return new Promise(function (resolve) {
          function pump() {
            while (next < total && next - done < 12) {
              (function (i) {
                block(i).then(function (bmp) {
                  if (bmp) {
                    var bx = i % across, by = Math.floor(i / across);
                    ovs.forEach(function (o) { o.g.drawImage(bmp, bx * bw / o.f, by * bh / o.f, bmp.width / o.f, bmp.height / o.f); });
                  }
                  done++;
                  if (progress && done % 200 === 0) progress(done / total);
                  if (done === total) resolve(ovs); else pump();
                });
              })(next++);
            }
          }
          pump();
        });
      }
    };
  }

  /** Any image the browser can decode itself (JPEG, PNG, WebP...). */
  function bitmapSource(bmp) {
    return {
      w: bmp.width, h: bmp.height,
      window: function (u0, v0, u1, v1) { return Promise.resolve({ canvas: bmp, ox: 0, oy: 0, k: 1, sx: Math.max(0, Math.floor(u0)), sy: Math.max(0, Math.floor(v0)), sw: Math.min(bmp.width, Math.ceil(u1)) - Math.max(0, Math.floor(u0)), sh: Math.min(bmp.height, Math.ceil(v1)) - Math.max(0, Math.floor(v0)) }); },
      overviews: function (factors) {
        return Promise.resolve(factors.map(function (f) {
          var c = document.createElement('canvas'); c.width = Math.ceil(bmp.width / f); c.height = Math.ceil(bmp.height / f);
          var g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, c.width, c.height);
          return { f: f, canvas: c };
        }));
      }
    };
  }

  /** Other TIFF compressions, through geotiff.js. */
  function geotiffJsSource(blob) {
    return loadScript(GEOTIFF_JS).then(function () { return GeoTIFF.fromBlob(blob); }).then(function (tif) { return tif.getImage(); }).then(function (img) {
      var W = img.getWidth(), H = img.getHeight(), spp = img.getSamplesPerPixel();
      function toCanvas(r, w, h) {
        var c = document.createElement('canvas'); c.width = w; c.height = h;
        var g = c.getContext('2d'), id = g.createImageData(w, h), d = id.data;
        for (var i = 0, n = w * h; i < n; i++) {
          if (spp >= 3) { d[i * 4] = r[i * spp]; d[i * 4 + 1] = r[i * spp + 1]; d[i * 4 + 2] = r[i * spp + 2]; d[i * 4 + 3] = spp >= 4 ? r[i * spp + 3] : 255; }
          else { d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = r[i]; d[i * 4 + 3] = 255; }
        }
        g.putImageData(id, 0, 0); return c;
      }
      return {
        w: W, h: H,
        window: function (u0, v0, u1, v1) {
          u0 = Math.max(0, Math.floor(u0)); v0 = Math.max(0, Math.floor(v0)); u1 = Math.min(W, Math.ceil(u1)); v1 = Math.min(H, Math.ceil(v1));
          return img.readRasters({ window: [u0, v0, u1, v1], interleave: true }).then(function (r) { return { canvas: toCanvas(r, u1 - u0, v1 - v0), ox: u0, oy: v0, k: 1 }; });
        },
        overviews: function (factors) {
          return Promise.all(factors.map(function (f) {
            var w = Math.ceil(W / f), h = Math.ceil(H / f);
            return img.readRasters({ width: w, height: h, interleave: true, resampleMethod: 'bilinear' }).then(function (r) { return { f: f, canvas: toCanvas(r, w, h) }; });
          }));
        }
      };
    });
  }

  // ---------------------------------------------------------------- open a file (+ side files)
  /**
   * open(file, sidecars) -> Promise<raster>
   * sidecars: { ext: text } for .tfw/.jgw/.pgw/.wld/.prj/.aux.xml
   * raster: { w, h, source, georef: { affine, crs } | null, crsName, toPixel(lat,lng) }
   */
  function open(file, side) {
    side = side || {};
    var isTiff = /\.tiff?$/i.test(file.name) || file.type === 'image/tiff';
    var p;
    if (isTiff) {
      p = parseTiff(file).then(function (tags) {
        var keys = geoKeys(tags), comp = tags[259] ? tags[259][0] : 1;
        var photometric = tags[262] ? tags[262][0] : 2, spp = tags[277] ? tags[277][0] : 1, planar = tags[284] ? tags[284][0] : 1;
        var src = (comp === 7 && (photometric === 2 || photometric === 6 || photometric === 1) && planar === 1 && spp <= 3)
          ? Promise.resolve(jpegTiffSource(file, tags)) : geotiffJsSource(file);
        var aux = auxXml(side['aux.xml']);
        var affine = affineFromTags(tags, keys) || aux.affine || (side.tfw || side.wld ? worldFile(side.tfw || side.wld) : null);
        var crs = (keys[1024] || keys[2048] || keys[3072]) ? crsFromKeys(keys) : (aux.crs || crsFromWkt(side.prj));
        return src.then(function (s) { return { source: s, affine: affine, crs: crs }; });
      });
    } else {
      p = createImageBitmap(file).then(function (bmp) {
        var wf = side.jgw || side.pgw || side.wld || side.tfw || side.gfw, aux = auxXml(side['aux.xml']);
        var affine = aux.affine || (wf ? worldFile(wf) : null);
        return { source: bitmapSource(bmp), affine: affine, crs: aux.crs || crsFromWkt(side.prj) };
      });
    }
    return p.then(function (r) {
      var out = { w: r.source.w, h: r.source.h, source: r.source, georef: null };
      if (!r.affine) return out;
      var crsInfo = r.crs;
      if (!crsInfo) {   // no CRS info: lat/long if the numbers look like degrees
        var x = r.affine[2], y = r.affine[5];
        crsInfo = Math.abs(x) <= 180 && Math.abs(y) <= 90 ? { geographic: true, code: 4326, label: 'lat/long (assumed)' } : null;
        if (!crsInfo) { out.georefError = 'the coordinate system is unknown (add the .prj file)'; return out; }
      }
      return makeCrs(crsInfo).then(function (crs) {
        var a = r.affine, det = a[0] * a[4] - a[1] * a[3];
        out.georef = { affine: a, crs: crsInfo };
        out.crsName = crs.name;
        out.toPixel = function (lat, lng) {
          var xy = crs.toCrs(lat, lng), dx = xy[0] - a[2], dy = xy[1] - a[5];
          return [(a[4] * dx - a[1] * dy) / det, (-a[3] * dx + a[0] * dy) / det];
        };
        out.cornerLatLngs = cornersFromPixels(out);
        return out;
      }, function (err) { out.georefError = err.message; return out; });
    });
  }
  /** Approximate lat/lng bounds by inverting toPixel numerically (Newton from a guess). */
  function cornersFromPixels(r) {
    function inv(u, v) {
      var lat = 0, lng = 0, a = r.georef.affine;
      if (r.georef.crs.geographic) return [a[3] * u + a[4] * v + a[5], a[0] * u + a[1] * v + a[2]];
      // start near the centre of South Africa and iterate
      lat = -30; lng = 24;
      for (var it = 0; it < 30; it++) {
        var p = r.toPixel(lat, lng), e = 1e-4;
        var pu = r.toPixel(lat + e, lng), pl = r.toPixel(lat, lng + e);
        var j11 = (pu[0] - p[0]) / e, j12 = (pl[0] - p[0]) / e, j21 = (pu[1] - p[1]) / e, j22 = (pl[1] - p[1]) / e;
        var du = u - p[0], dv = v - p[1], dt = j11 * j22 - j12 * j21;
        if (!dt) break;
        lat += (j22 * du - j12 * dv) / dt; lng += (-j21 * du + j11 * dv) / dt;
        if (Math.abs(du) + Math.abs(dv) < 0.01) break;
      }
      return [lat, lng];
    }
    return [inv(0, 0), inv(r.w, 0), inv(r.w, r.h), inv(0, r.h)];
  }

  // ---------------------------------------------------------------- Leaflet layer
  var RasterLayer = L.GridLayer.extend({
    options: { tileSize: 256, maxZoom: 22, pane: 'georefPane', updateWhenIdle: false, keepBuffer: 2 },
    initialize: function (raster, options) {
      L.setOptions(this, options);
      this._r = raster;
      this._ovs = [];
      this.options.bounds = L.latLngBounds(raster.cornerLatLngs).pad(0.01);
    },
    /** Build overviews (1/4 and 1/16) so zoomed-out views don't decode the whole map each time. */
    prepare: function (progress) {
      var self = this, r = this._r;
      if (this._prep) return this._prep;
      var factors = [4, 16].filter(function (f) { return Math.max(r.w, r.h) / f >= 256; });
      this._prep = r.source.overviews(factors, progress).then(function (ovs) { self._ovs = ovs; self.redraw(); return self; });
      return this._prep;
    },
    _region: function (u0, v0, u1, v1, f) {
      // choose the coarsest overview that is still at least as sharp as needed
      var best = null;
      this._ovs.forEach(function (o) { if (o.f <= f * 1.6 && (!best || o.f > best.f)) best = o; });
      if (best) {
        var sx = Math.max(0, Math.floor(u0 / best.f) - 1), sy = Math.max(0, Math.floor(v0 / best.f) - 1);
        var sw = Math.min(best.canvas.width, Math.ceil(u1 / best.f) + 1) - sx, sh = Math.min(best.canvas.height, Math.ceil(v1 / best.f) + 1) - sy;
        return Promise.resolve({ canvas: best.canvas, ox: 0, oy: 0, k: best.f, sx: sx, sy: sy, sw: sw, sh: sh });
      }
      if (f > 6 && !this._ovs.length) return Promise.resolve(null);   // overviews still being prepared
      return this._r.source.window(u0, v0, u1, v1);
    },
    createTile: function (coords, done) {
      var tile = document.createElement('canvas'), ts = this.getTileSize();
      tile.width = ts.x; tile.height = ts.y;
      var map = this._map, r = this._r, z = coords.z, x0 = coords.x * ts.x, y0 = coords.y * ts.y;
      var c = [[x0, y0], [x0 + ts.x, y0], [x0, y0 + ts.y], [x0 + ts.x, y0 + ts.y]].map(function (q) {
        var ll = map.unproject(L.point(q[0], q[1]), z); return r.toPixel(ll.lat, ll.lng);
      });
      var us = c.map(function (q) { return q[0]; }), vs = c.map(function (q) { return q[1]; });
      var u0 = Math.min.apply(null, us), u1 = Math.max.apply(null, us), v0 = Math.min.apply(null, vs), v1 = Math.max.apply(null, vs);
      if (u1 < 0 || v1 < 0 || u0 > r.w || v0 > r.h) { setTimeout(function () { done(null, tile); }, 0); return tile; }
      var TL = c[0], ax = (c[1][0] - TL[0]) / ts.x, ay = (c[1][1] - TL[1]) / ts.x, bx = (c[2][0] - TL[0]) / ts.y, by = (c[2][1] - TL[1]) / ts.y;
      var f = Math.sqrt(ax * ax + ay * ay);   // source pixels per screen pixel
      this._region(u0, v0, u1, v1, f).then(function (reg) {
        if (reg) {
          var g = tile.getContext('2d'), det = ax * by - bx * ay, k = reg.k;
          var ex = reg.ox - TL[0], ey = reg.oy - TL[1];
          g.imageSmoothingEnabled = true; g.imageSmoothingQuality = f > 1 ? 'high' : 'medium';
          g.setTransform(by * k / det, -ay * k / det, -bx * k / det, ax * k / det, (by * ex - bx * ey) / det, (-ay * ex + ax * ey) / det);
          if (reg.sw !== undefined) { if (reg.sw > 0 && reg.sh > 0) g.drawImage(reg.canvas, reg.sx, reg.sy, reg.sw, reg.sh, reg.sx, reg.sy, reg.sw, reg.sh); }
          else g.drawImage(reg.canvas, 0, 0);
        }
        done(null, tile);
      }, function (err) { done(err, tile); });
      return tile;
    }
  });

  window.Raster = { open: open, Layer: RasterLayer, parseTiff: parseTiff, crsDef: crsDef,
                   loadProj4: function () { return loadScript(PROJ4_JS); } };
})();
