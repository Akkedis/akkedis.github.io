/* Routing along a river or stream course (kloofing, river walks): the shortest way along the waterways mapped in
   OpenStreetMap between two clicks. Used by the planner when the routing choice is "River / stream course". */
(function () {
  'use strict';
  var P = window.Planner; if (!P || !P.overpass) return;
  var U = P.util;
  var SNAP = 400;      // metres: how far a click may be from a mapped waterway

  function bboxAround(a, b, f) {
    var d = U.dist(a, b), pad = Math.max(800, d * f), dLat = pad / 110540, dLng = pad / (Math.cos(a[0] * Math.PI / 180) * 111320);
    return [Math.min(a[0], b[0]) - dLat, Math.min(a[1], b[1]) - dLng, Math.max(a[0], b[0]) + dLat, Math.max(a[1], b[1]) + dLng];
  }
  var cache = {};
  function waterways(bb) {
    var key = bb.map(function (v) { return v.toFixed(3); }).join(',');
    if (!cache[key]) cache[key] = P.overpass('[out:json][timeout:40];way["waterway"~"^(river|stream|canal|brook|drain|ditch|wadi|tidal_channel)$"](' + key + ');out body geom qt;', 45000)
      .catch(function (err) { delete cache[key]; throw err; });
    return cache[key];
  }
  /** Graph from the ways: nodes by OSM id, edges with lengths. */
  function graph(js) {
    var pos = {}, adj = {};
    function add(u, v, w) { (adj[u] = adj[u] || []).push([v, w]); (adj[v] = adj[v] || []).push([u, w]); }
    var segs = [];
    (js.elements || []).forEach(function (el) {
      if (el.type !== 'way' || !el.geometry || !el.nodes) return;
      for (var i = 0; i < el.nodes.length; i++) {
        var id = 'n' + el.nodes[i], g = el.geometry[i]; if (!g) continue;
        pos[id] = [g.lat, g.lon];
        if (i) { var pid = 'n' + el.nodes[i - 1]; if (pos[pid]) { add(pid, id, U.dist(pos[pid], pos[id])); segs.push([pid, id, el.tags && el.tags.name]); } }
      }
    });
    return { pos: pos, adj: adj, segs: segs };
  }
  /** Nearest point on the network to q: { seg, pt, d }. */
  function snap(G, q) {
    var best = null, kx = Math.cos(q[0] * Math.PI / 180) * 111320, ky = 110540;
    G.segs.forEach(function (s) {
      var a = G.pos[s[0]], b = G.pos[s[1]];
      var ax = (a[1] - q[1]) * kx, ay = (a[0] - q[0]) * ky, bx = (b[1] - q[1]) * kx, by = (b[0] - q[0]) * ky;
      var dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
      var d = Math.hypot(ax + t * dx, ay + t * dy);
      if (!best || d < best.d) best = { seg: s, t: t, d: d, pt: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] };
    });
    return best;
  }
  function shortest(G, from, to) {
    var dist = {}, prev = {}, done = {}, heap = [[0, from]];
    dist[from] = 0;
    function push(x) { heap.push(x); var i = heap.length - 1; while (i > 0) { var p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; var t = heap[p]; heap[p] = heap[i]; heap[i] = t; i = p; } }
    function pop() {
      var top = heap[0], last = heap.pop();
      if (heap.length) { heap[0] = last; var i = 0; for (;;) { var l = 2 * i + 1, r = l + 1, m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; var t = heap[m]; heap[m] = heap[i]; heap[i] = t; i = m; } }
      return top;
    }
    heap = []; push([0, from]);
    while (heap.length) {
      var cur = pop(), u = cur[1];
      if (done[u]) continue; done[u] = 1;
      if (u === to) break;
      (G.adj[u] || []).forEach(function (e) {
        var nd = cur[0] + e[1];
        if (dist[e[0]] === undefined || nd < dist[e[0]]) { dist[e[0]] = nd; prev[e[0]] = u; push([nd, e[0]]); }
      });
    }
    if (dist[to] === undefined) return null;
    var path = [to]; while (path[0] !== from) path.unshift(prev[path[0]]);
    return path;
  }
  /** Add a virtual node on segment s at point pt, linked to the segment's ends. */
  function insert(G, sn, id) {
    var a = sn.seg[0], b = sn.seg[1];
    G.pos[id] = sn.pt; G.adj[id] = [];
    [a, b].forEach(function (v) { var w = U.dist(sn.pt, G.pos[v]); G.adj[id].push([v, w]); G.adj[v].push([id, w]); });
  }
  function route(a, b, factor) {
    return waterways(bboxAround(a, b, factor)).then(function (js) {
      var G = graph(js);
      if (!G.segs.length) throw new Error('no river or stream mapped here');
      var sa = snap(G, a), sb = snap(G, b);
      if (sa.d > SNAP || sb.d > SNAP) throw new Error('no river or stream mapped within ' + SNAP + ' m of ' + (sa.d > SNAP ? 'the start' : 'where you clicked'));
      insert(G, sa, 'A'); insert(G, sb, 'B');
      if (sa.seg === sb.seg) {      // both on the same segment: link them directly too
        var w = U.dist(sa.pt, sb.pt); G.adj.A.push(['B', w]); G.adj.B.push(['A', w]);
      }
      var path = shortest(G, 'A', 'B');
      if (!path) { var e = new Error('the waterways here are not connected between these points'); e.disconnected = true; throw e; }
      var c = path.map(function (id) { return G.pos[id]; });
      var names = {}; G.segs.forEach(function (s) { if (s[2]) names[s[2]] = 1; });
      if (U.dist(a, c[0]) < 3) c.shift();
      if (U.dist(b, c[c.length - 1]) > 15) c.push(b);
      c.warning = sa.d > 60 || sb.d > 60 ? 'Joined the river ' + Math.round(Math.max(sa.d, sb.d)) + ' m from where you clicked (straight sections added).' : null;
      return c;
    });
  }
  P.riverRoute = function (a, b) {
    return route(a, b, 0.4).catch(function (err) {
      if (err.disconnected) return route(a, b, 1.5);      // perhaps they join outside the first box
      throw err;
    });
  };
})();
