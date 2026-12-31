// TeslaMap - Motion, route and sun maths (no DOM, shared by the live map and the tests)
(function (root) {
  const RAD = Math.PI / 180;
  const EARTH = 6371008.8;
  const TELEPORT_METERS = 50000;

  function clamp(x, a, b) { return Math.min(b, Math.max(a, x)); }
  function smooth(a, b, x) { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

  // Signed turn in degrees, in [-180, 180), to go from one compass angle to another
  function shortestTurn(from, to) {
    return ((((to - from) % 360) + 540) % 360) - 180;
  }

  function distanceMeters(a, b) {
    const x = (b.lon - a.lon) * RAD * Math.cos((a.lat + b.lat) / 2 * RAD);
    const y = (b.lat - a.lat) * RAD;
    return Math.hypot(x, y) * EARTH;
  }

  // Interpolates the car pose between server updates. Every new animation starts from the pose
  // currently on screen (position AND heading), so an update arriving early never rewinds the car.
  function createTracker() {
    let from = null;
    let to = null;
    let start = 0;
    let duration = 0;
    let lastChange = null;

    function sample(now) {
      if (!to) return null;
      const p = duration > 0 ? clamp((now - start) / duration, 0, 1) : 1;
      return {
        lat: from.lat + (to.lat - from.lat) * p,
        lon: from.lon + (to.lon - from.lon) * p,
        heading: from.heading + (to.heading - from.heading) * p,
        done: p >= 1
      };
    }

    function setTarget(lat, lon, heading, now) {
      const h = Number.isFinite(heading) ? heading : (to ? to.heading : 0);
      // Repeated snapshots (admin stream ticks, battery updates) must not restart the motion
      if (to && to.lat === lat && to.lon === lon && shortestTurn(to.heading, h) === 0) {
        return { changed: false, snapped: false, meters: 0 };
      }
      const current = sample(now);
      const meters = current ? distanceMeters(current, { lat, lon }) : 0;
      const snapped = !current || meters > TELEPORT_METERS;
      if (snapped) {
        from = { lat, lon, heading: h };
        to = { lat, lon, heading: h };
        duration = 0;
      } else {
        const delta = now - lastChange;
        from = { lat: current.lat, lon: current.lon, heading: current.heading };
        to = { lat, lon, heading: current.heading + shortestTurn(current.heading, h) };
        duration = delta >= 300 && delta <= 6000 ? delta : 1500;
      }
      start = now;
      lastChange = now;
      return { changed: true, snapped, meters };
    }

    function reset() { from = null; to = null; lastChange = null; }

    return { setTarget, sample, reset };
  }

  // Splits a [lat, lon] route at the car: the segment it is on, and the first point still ahead.
  function routeAhead(car, route, lastIndex) {
    if (!car || !route || route.length < 2) return { index: 0, next: 0 };
    const k = Math.cos(car.lat * RAD);
    let best = { d2: Infinity, index: 0, t: 0 };

    function scan(begin, end) {
      for (let i = begin; i < end; i++) {
        const a = route[i];
        const b = route[i + 1];
        const dx = (b[1] - a[1]) * k;
        const dy = b[0] - a[0];
        const px = (car.lon - a[1]) * k;
        const py = car.lat - a[0];
        const l2 = dx * dx + dy * dy;
        const t = l2 > 0 ? clamp((px * dx + py * dy) / l2, 0, 1) : 0;
        const d2 = (px - t * dx) ** 2 + (py - t * dy) ** 2;
        if (d2 < best.d2) best = { d2, index: i, t };
      }
    }

    const begin = clamp((lastIndex || 0) - 2, 0, route.length - 2);
    scan(begin, route.length - 1);
    // Far from the remembered part of the route (reset, reroute): also look behind
    if (best.d2 > 0.0001) scan(0, begin);
    return { index: best.index, next: best.t <= 0.001 ? best.index : best.index + 1 };
  }

  // Splits a [lat, lon] track into contiguous segments whenever consecutive points
  // jump further than maxGapMeters (e.g. safe zone crossing or separate trips).
  function splitTrack(points, maxGapMeters) {
    if (!points || points.length < 2) return [];
    const segments = [];
    let current = [points[0]];
    for (let i = 1; i < points.length; i++) {
      const prev = points[i - 1];
      const next = points[i];
      if (distanceMeters({ lat: prev[0], lon: prev[1] }, { lat: next[0], lon: next[1] }) > maxGapMeters) {
        if (current.length > 1) segments.push(current);
        current = [next];
      } else {
        current.push(next);
      }
    }
    if (current.length > 1) segments.push(current);
    return segments;
  }

  // Sun elevation and compass azimuth in degrees (same model as Météo solaire 3D)
  function sunPosition(timeMs, lat, lon) {
    const d = new Date(timeMs);
    const doy = Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 0)) / 864e5);
    const utcHours = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
    const phi = lat * RAD;
    const dec = 23.44 * RAD * Math.sin(2 * Math.PI * (284 + doy) / 365);
    const b = 2 * Math.PI * (doy - 81) / 364;
    const eot = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b);
    const hourAngle = (utcHours + lon / 15 + eot / 60 - 12) * 15 * RAD;
    const sinEl = Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(hourAngle);
    const south = Math.atan2(Math.sin(hourAngle), Math.cos(hourAngle) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
    return {
      elevation: Math.asin(clamp(sinEl, -1, 1)) / RAD,
      azimuth: (south / RAD + 540) % 360
    };
  }

  root.TMMotion = { clamp, smooth, shortestTurn, distanceMeters, createTracker, routeAhead, splitTrack, sunPosition };
})(globalThis);
