/* Weather forecast from Open-Meteo (free, no key): for any spot (right-click, points of interest) at its own height,
   and along the line for the planned start: what you can expect at the start, the high point and the finish at the
   hour you will be there. */
(function () {
  'use strict';
  var P = window.Planner; if (!P) return;
  var U = P.util, esc = U.escapeXml, map = P.map;

  var WMO = { 0: ['☀', 'Clear'], 1: ['🌤', 'Mostly clear'], 2: ['⛅', 'Partly cloudy'], 3: ['☁', 'Overcast'], 45: ['🌫', 'Fog'], 48: ['🌫', 'Rime fog'],
    51: ['🌦', 'Light drizzle'], 53: ['🌦', 'Drizzle'], 55: ['🌧', 'Heavy drizzle'], 56: ['🌧', 'Freezing drizzle'], 57: ['🌧', 'Freezing drizzle'],
    61: ['🌦', 'Light rain'], 63: ['🌧', 'Rain'], 65: ['🌧', 'Heavy rain'], 66: ['🌧', 'Freezing rain'], 67: ['🌧', 'Freezing rain'],
    71: ['🌨', 'Light snow'], 73: ['🌨', 'Snow'], 75: ['❄', 'Heavy snow'], 77: ['🌨', 'Snow grains'], 80: ['🌦', 'Showers'], 81: ['🌧', 'Showers'],
    82: ['⛈', 'Violent showers'], 85: ['🌨', 'Snow showers'], 86: ['❄', 'Snow showers'], 95: ['⛈', 'Thunderstorm'], 96: ['⛈', 'Thunderstorm, hail'], 99: ['⛈', 'Thunderstorm, hail'] };
  function wx(code) { return WMO[code] || ['?', 'Code ' + code]; }
  function compass(deg) { return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((deg % 360) + 360) % 360 / 45) % 8]; }
  function windArrow(deg) { return '<span class="wx-arrow" style="transform:rotate(' + Math.round(deg + 180) + 'deg)" title="from ' + compass(deg) + '">↑</span>'; }

  // ---------------- forecasts: light, shared, queued, cached (Open-Meteo's free service limits how often it may be asked) ----------------
  var cache = {}, LSKEY = 'planner.wx', TTL = 60 * 60000, queue = Promise.resolve(), coolUntil = 0;
  var stored = {}; try { stored = JSON.parse(localStorage.getItem(LSKEY)) || {}; } catch (e) { stored = {}; }
  function keep(key, js) {
    stored[key] = { t: Date.now(), js: js };
    var keys = Object.keys(stored).sort(function (x, y) { return stored[y].t - stored[x].t; });
    keys.slice(20).forEach(function (k) { delete stored[k]; });                // at most 20 forecasts kept
    try { localStorage.setItem(LSKEY, JSON.stringify(stored)); } catch (e) { stored = {}; try { localStorage.removeItem(LSKEY); } catch (e2) { /* ignore */ } }
  }
  var HOURLY_LITE = 'temperature_2m,apparent_temperature,precipitation_probability,precipitation,weather_code,cloud_cover,wind_speed_10m,wind_gusts_10m,wind_direction_10m,uv_index';
  /** Forecast for a spot. opts.lite: hourly values only (along the route); opts.days: days needed (default 16).
      Spots snap to a ~2 km grid and heights to 25 m, so nearby requests share one forecast. */
  function forecast(lat, lng, ele, opts) {
    opts = opts || {};
    var la = Math.round(lat / 0.02) * 0.02, ln = Math.round(lng / 0.02) * 0.02, el = ele === null || ele === undefined || isNaN(ele) ? null : Math.round(ele / 25) * 25;
    var need = opts.days || 16, days = need <= 3 ? 3 : need <= 7 ? 7 : 16, lite = !!opts.lite;     // a few fixed lengths, so forecasts are shared
    var base = la.toFixed(2) + ',' + ln.toFixed(2) + ',' + (el === null ? '' : el), key = base + (lite ? ',L' + days : ',F');
    // a longer forecast (or the full one) also answers the question
    var answers = lite ? [3, 7, 16].filter(function (d) { return d >= days; }).map(function (d) { return base + ',L' + d; }).concat([base + ',F']) : [key];
    for (var a = 0; a < answers.length; a++) {
      var k = answers[a];
      if (!cache[k] && stored[k] && Date.now() - stored[k].t < TTL) cache[k] = { t: stored[k].t, p: Promise.resolve(stored[k].js) };
      if (cache[k] && Date.now() - cache[k].t < TTL) return cache[k].p;
    }
    var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + la.toFixed(2) + '&longitude=' + ln.toFixed(2) +
      (el === null ? '' : '&elevation=' + el) + '&timezone=auto&wind_speed_unit=kmh&forecast_days=' + (lite ? days : 16) +
      (lite ? '&hourly=' + HOURLY_LITE :
        '&daily=weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,precipitation_sum,precipitation_probability_max,' +
        'wind_speed_10m_max,wind_gusts_10m_max,wind_direction_10m_dominant,uv_index_max,sunrise,sunset&hourly=' + HOURLY_LITE + ',relative_humidity_2m');
    function attempt(tries) {
      // one request at a time, a little apart; after a "too many requests" everyone waits
      queue = queue.then(function () { var wait = Math.max(250, coolUntil - Date.now()); return new Promise(function (r) { setTimeout(r, wait); }); });
      return queue.then(function () { return fetch(url); }).then(function (r) {
        if (r.status === 429 && tries < 3) {
          var secs = [30, 60, 120][tries]; coolUntil = Date.now() + secs * 1000;
          P.emit('wxbusy', secs);
          return attempt(tries + 1);
        }
        if (!r.ok) throw new Error(r.status === 429 ? 'Open-Meteo is busy (too many requests): try again in a few minutes' : 'HTTP ' + r.status);
        return r.json();
      });
    }
    var p = attempt(0).then(function (js) { keep(key, js); return js; });
    cache[key] = { t: Date.now(), p: p };
    p.catch(function () { delete cache[key]; });
    return p;
  }
  /** Index of the forecast hour nearest to date d (forecast times are local to the place, ISO without zone + utc_offset_seconds). */
  function hourIndex(js, d) {
    var off = js.utc_offset_seconds * 1000, best = -1, bd = Infinity;
    js.hourly.time.forEach(function (t, i) { var ms = Date.parse(t + 'Z') - off, dd = Math.abs(ms - d.getTime()); if (dd < bd) { bd = dd; best = i; } });
    return bd <= 90 * 60000 ? best : -1;
  }

  // ---------------- the panel ----------------
  var panel = document.createElement('div'); panel.id = 'wx-panel'; panel.hidden = true;
  document.getElementById('main').appendChild(panel);
  L.DomEvent.disableClickPropagation(panel); L.DomEvent.disableScrollPropagation(panel);
  function open(html) { panel.innerHTML = '<button class="icon-btn wx-x" title="Close">✕</button>' + html; panel.hidden = false; panel.querySelector('.wx-x').onclick = function () { panel.hidden = true; }; }

  /** Forecast for one spot: 16 days, click a day for its hours. */
  function weatherAt(q, name, ele) {
    var lat = q[0], lng = q[1];
    var go = function (h) {
      open('<div class="wx-head"><b>' + esc(name || 'Weather') + '</b><span class="hint">' + (isNaN(h) ? '' : ' at ' + Math.round(h) + ' m') + ' · loading…</span></div>');
      forecast(lat, lng, h).then(function (js) { renderSpot(js, name, h); })
        .catch(function (err) { open('<div class="wx-head"><b>' + esc(name || 'Weather') + '</b></div><p class="hint">No forecast (' + esc(err.message) + ').</p>'); });
    };
    if (ele !== null && ele !== undefined && !isNaN(ele)) go(ele);
    else P.elevation.load([q]).then(function () { go(P.elevation.at(lat, lng)); });
  }
  function renderSpot(js, name, h) {
    var d = js.daily, rows = '';
    d.time.forEach(function (t, i) {
      var w = wx(d.weather_code[i]), dt = new Date(t + 'T12:00:00');
      rows += '<tr data-i="' + i + '"><td>' + dt.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) + '</td>' +
        '<td class="wx-ic" title="' + w[1] + '">' + w[0] + '</td><td><b>' + Math.round(d.temperature_2m_max[i]) + '°</b> / ' + Math.round(d.temperature_2m_min[i]) + '°</td>' +
        '<td>' + (d.precipitation_sum[i] >= 0.1 ? d.precipitation_sum[i].toFixed(1) + ' mm' : '–') + (d.precipitation_probability_max[i] != null ? ' <span class="hint">' + d.precipitation_probability_max[i] + '%</span>' : '') + '</td>' +
        '<td>' + windArrow(d.wind_direction_10m_dominant[i]) + Math.round(d.wind_speed_10m_max[i]) + '<span class="hint">/' + Math.round(d.wind_gusts_10m_max[i]) + '</span></td>' +
        '<td>' + (d.uv_index_max[i] != null ? Math.round(d.uv_index_max[i]) : '') + '</td></tr><tr class="wx-hours" hidden><td colspan="6"></td></tr>';
    });
    open('<div class="wx-head"><b>' + esc(name || 'Weather') + '</b><span class="hint"> at ' + Math.round(isNaN(h) ? js.elevation : h) + ' m (temperatures for that height)</span></div>' +
      '<table class="wx-tab"><thead><tr><th>Day</th><th></th><th>Max/min</th><th>Rain</th><th title="Wind, km/h: mean / gusts">Wind km/h</th><th title="UV index">UV</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<p class="hint">Click a day for its hours. Forecast: <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a>; days 8-16 are rough.</p>');
    panel.querySelectorAll('tr[data-i]').forEach(function (tr) {
      tr.onclick = function () {
        var nx = tr.nextSibling, i = +tr.dataset.i;
        if (!nx.hidden) { nx.hidden = true; return; }
        nx.firstChild.innerHTML = hoursHtml(js, i); nx.hidden = false;
      };
    });
  }
  /** The hours of one day as a table: a row for each value, with labels on the left. */
  function hoursHtml(js, dayIdx) {
    var hz = js.hourly, ks = [];
    for (var k = dayIdx * 24 + 5; k < dayIdx * 24 + 22 && k < hz.time.length; k += 2) ks.push(k);
    var rainBg = function (p) { return p >= 70 ? '#90caf9' : p >= 40 ? '#bbdefb' : p >= 20 ? '#e3f2fd' : ''; };
    var row = function (label, title, cell, cls) {
      return '<tr' + (cls ? ' class="' + cls + '"' : '') + '><th title="' + title + '">' + label + '</th>' + ks.map(cell).join('') + '</tr>';
    };
    return '<div class="wx-hrs-wrap"><table class="wx-hrs">' +
      row('Time', 'Local time at this spot', function (k) { return '<td class="wh-time">' + hz.time[k].slice(11, 16) + '</td>'; }) +
      row('Sky', 'The forecast weather (hover an icon for words)', function (k) { var w = wx(hz.weather_code[k]); return '<td class="wh-sky" title="' + w[1] + '">' + w[0] + '</td>'; }) +
      row('Temp', 'Air temperature, °C, at this height', function (k) { return '<td class="wh-temp">' + Math.round(hz.temperature_2m[k]) + '°</td>'; }) +
      row('Feels', 'Feels like, °C: colder with wind, warmer with sun and humidity', function (k) { return '<td>' + Math.round(hz.apparent_temperature[k]) + '°</td>'; }) +
      row('Rain', 'Chance of rain in that hour', function (k) { var p = hz.precipitation_probability[k]; return '<td style="background:' + rainBg(p || 0) + '">' + (p != null ? p + '%' : '') + (hz.precipitation[k] >= 0.1 ? '<small>' + hz.precipitation[k].toFixed(1) + ' mm</small>' : '') + '</td>'; }) +
      row('Wind', 'Wind in km/h: average / gusts. The arrow points where the wind blows to (hover it: where it comes from)', function (k) {
        return '<td class="wh-wind">' + windArrow(hz.wind_direction_10m[k]) + '<b>' + Math.round(hz.wind_speed_10m[k]) + '</b><small>gust ' + Math.round(hz.wind_gusts_10m[k]) + '</small></td>'; }) +
      row('Cloud', 'Cloud cover: how much of the sky is covered', function (k) { return '<td>' + hz.cloud_cover[k] + '%</td>'; }) +
      '</table></div>';
  }

  /** Along the line: start, high point and finish at the hour you will be there (planned start time). */
  function weatherRoute() {
    var prof = P.profile(), est = P.estimate();
    if (!prof || !est) { P.toast('Draw or open a line first.', 3000); return; }
    var st = P.startDate ? P.startDate() : new Date(), n = prof.p.length, hiI = 0, sc = P.schedule ? P.schedule() : null;
    for (var i = 0; i < n; i++) if (prof.e[i] > prof.e[hiI]) hiI = i;
    var spots = [{ name: 'Start', i: 0 }, { name: 'High point', i: hiI }, { name: 'Finish', i: n - 1 }];
    if (hiI === 0 || hiI === n - 1) spots.splice(1, 1);
    // several days: also each overnight stop, and each day's high point
    if (sc && sc.days.length > 1) {
      spots = [{ name: 'Start', i: 0 }];
      sc.days.forEach(function (dy, k) {
        var h = dy.i0; for (var j = dy.i0; j <= dy.i1; j++) if (prof.e[j] > prof.e[h]) h = j;
        if (h !== dy.i0 && h !== dy.i1) spots.push({ name: 'Day ' + (k + 1) + ' high point', i: h });
        spots.push({ name: k === sc.days.length - 1 ? 'Finish' : 'End of day ' + (k + 1), i: dy.i1, day: k });
      });
    }
    var atTime = function (s) { return sc ? new Date(s.day !== undefined ? sc.days[s.day].finish.getTime() : sc.t[s.i]) : new Date(st.getTime() + est[s.i] * 3600000); };
    var lastT = sc ? sc.days[sc.days.length - 1].finish : new Date(st.getTime() + est[n - 1] * 3600000);
    var days = (st - Date.now()) / 864e5;
    open('<div class="wx-head"><b>Weather along the line</b><span class="hint"> · loading…</span></div>');
    if ((lastT - Date.now()) / 864e5 > 15.9) { open('<div class="wx-head"><b>Weather along the line</b></div><p class="hint">The start (' + st.toLocaleDateString() + ') is more than 16 days away: no forecast yet.</p>'); return; }
    var needDays = Math.ceil((lastT - Date.now()) / 864e5) + 1;
    Promise.all(spots.map(function (s) { var q = prof.p[s.i]; return forecast(q[0], q[1], prof.e[s.i], { lite: true, days: needDays }); })).then(function (all) {
      var rows = '', worst = { gust: 0, rain: 0, tmin: 99, tmax: -99 };
      spots.forEach(function (s, k) {
        var js = all[k], at = atTime(s), hi = hourIndex(js, at), hz = js.hourly;
        if (hi < 0) { rows += '<tr><td>' + s.name + '</td><td colspan="5" class="hint">outside the forecast</td></tr>'; return; }
        var w = wx(hz.weather_code[hi]);
        worst.gust = Math.max(worst.gust, hz.wind_gusts_10m[hi]); worst.rain = Math.max(worst.rain, hz.precipitation_probability[hi] || 0);
        worst.tmin = Math.min(worst.tmin, hz.apparent_temperature[hi]); worst.tmax = Math.max(worst.tmax, hz.temperature_2m[hi]);
        rows += '<tr><td><b>' + s.name + '</b><br><span class="hint">' + (sc && sc.days.length > 1 ? at.toLocaleDateString(undefined, { weekday: 'short' }) + ' ' : '') + (at.getHours() < 10 ? '0' : '') + at.getHours() + ':' + (at.getMinutes() < 10 ? '0' : '') + at.getMinutes() + ' · ' + Math.round(prof.e[s.i]) + ' m</span></td><td class="wx-ic" title="' + w[1] + '">' + w[0] + '</td>' +
          '<td><b>' + Math.round(hz.temperature_2m[hi]) + '°</b><br><span class="hint">feels ' + Math.round(hz.apparent_temperature[hi]) + '°</span></td>' +
          '<td>' + (hz.precipitation_probability[hi] != null ? hz.precipitation_probability[hi] + '%' : '') + (hz.precipitation[hi] >= 0.1 ? '<br>' + hz.precipitation[hi].toFixed(1) + ' mm' : '') + '</td>' +
          '<td>' + windArrow(hz.wind_direction_10m[hi]) + Math.round(hz.wind_speed_10m[hi]) + '<br><span class="hint">gusts ' + Math.round(hz.wind_gusts_10m[hi]) + '</span></td>' +
          '<td>☁' + hz.cloud_cover[hi] + '%</td></tr>';
      });
      var warn = [];
      if (worst.gust >= 60) warn.push('strong gusts (' + Math.round(worst.gust) + ' km/h)');
      if (worst.rain >= 60) warn.push('rain likely');
      if (worst.tmin <= 3) warn.push('cold (feels ' + Math.round(worst.tmin) + '°)');
      if (worst.tmax >= 32) warn.push('hot (' + Math.round(worst.tmax) + '°): carry extra water');
      var d0 = all[0].daily || { time: [] }, di = d0.time.indexOf(new Date(st.getTime() + all[0].utc_offset_seconds * 1000).toISOString().slice(0, 10));
      open('<div class="wx-head"><b>Weather along the line</b><span class="hint"> · ' + st.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) + ', start ' + P.clockAt(0) + '</span></div>' +
        (warn.length ? '<div class="day-warn">⚠ ' + warn.join(' · ') + '</div>' : '') +
        '<table class="wx-tab"><thead><tr><th>Where, when</th><th></th><th>Temp</th><th>Rain</th><th>Wind km/h</th><th>Cloud</th></tr></thead><tbody>' + rows + '</tbody></table>' +
        (di >= 0 ? '<p class="hint">That day at the start: ' + wx(d0.weather_code[di])[1].toLowerCase() + ', ' + Math.round(d0.temperature_2m_min[di]) + '–' + Math.round(d0.temperature_2m_max[di]) + '°, UV ' + Math.round(d0.uv_index_max[di] || 0) + '.</p>' : '') +
        '<p class="hint">Temperatures for each spot\'s height. Change the start time to see another hour. <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a>.</p>' +
        '<div class="btns"><button id="wx-hi">Full forecast at the high point</button></div>');
      U.$('wx-hi').onclick = function () { weatherAt(prof.p[hiI], 'High point', prof.e[hiI]); };
    }).catch(function (err) { open('<div class="wx-head"><b>Weather along the line</b></div><p class="hint">No forecast (' + esc(err.message) + ').</p>'); });
  }

  P.weather = weatherAt;
  P.forecast = forecast;
  P.forecastHour = hourIndex;
  P.wxCode = wx;
  P.windArrow = windArrow;
  P.weatherRoute = weatherRoute;
  P.menuItems.push(function (ll) { return [{ label: 'Weather forecast here', icon: '☁', action: function () { weatherAt([ll.lat, ll.lng], ll.lat.toFixed(4) + ', ' + ll.lng.toFixed(4)); } }]; });
  // a button next to the start time
  var row = document.querySelector('#day .day-row');
  if (row) { var b = document.createElement('button'); b.className = 'icon-btn'; b.textContent = '☁'; b.title = 'Forecast at the start, the high point and the finish, at the hour you will be there'; b.onclick = weatherRoute; row.appendChild(b); }
})();
