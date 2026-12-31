// TeslaMap - Live Map Client
(function () {
  const token = window.TESLAMAP_TOKEN;
  if (!token) return;

  const { createTracker, distanceMeters, routeAhead } = TMMotion;
  const tracker = createTracker();
  const MOVING_METERS = 3;
  const TAIL_MAX_GAP_METERS = 500;

  let view = null;
  let currentPose = null;
  let firstFix = true;
  let autoFollow = true;
  let moving = false;
  let animFrameId = null;
  let traveledCoords = [];
  let fullRouteCoords = [];
  let lastRouteIdx = -1;

  // DOM Elements
  const elStatusChip = document.getElementById('status-chip');
  const elDestTitle = document.getElementById('dest-title');
  const elEtaVal = document.getElementById('eta-val');
  const elMinVal = document.getElementById('min-val');
  const elDistVal = document.getElementById('dist-val');
  const elBatBox = document.getElementById('battery-box');
  const elBatVal = document.getElementById('battery-val');
  const elProgressPct = document.getElementById('progress-pct');
  const elProgressBar = document.getElementById('progress-bar');
  const elSafeZoneAlert = document.getElementById('safe-zone-alert');
  const elSafeZoneName = document.getElementById('safe-zone-name');
  const elRecenterBar = document.getElementById('recenter-bar-container');
  const elRecenterBtn = document.getElementById('recenter-btn');
  const elExpiredCard = document.getElementById('expired-card');
  const elClosedCard = document.getElementById('closed-card');
  const elTripSummarySection = document.getElementById('trip-summary-section');
  const elSummaryDistance = document.getElementById('summary-distance');
  const elSummaryDuration = document.getElementById('summary-duration');
  const elSummarySpeedBox = document.getElementById('summary-speed-box');
  const elSummarySpeed = document.getElementById('summary-speed');
  const elSummaryArrivalBox = document.getElementById('summary-arrival-box');
  const elSummaryArrival = document.getElementById('summary-arrival');
  const elPendingCard = document.getElementById('pending-card');
  const elPendingStartsAt = document.getElementById('pending-starts-at');
  const elTelemetrySheet = document.getElementById('telemetry-sheet');

  function setAutoFollow(enabled) {
    autoFollow = enabled;
    if (elRecenterBar) {
      const hidden = autoFollow || !currentPose || (lastTelemetry && lastTelemetry.in_safe_zone);
      elRecenterBar.classList.toggle('visible', !hidden);
    }
  }

  // Draws the car and the two line pieces that move with it
  function drawCar(pose) {
    currentPose = pose;
    view.setCar(pose);
    const here = [pose.lat, pose.lon];

    // The traveled line ends at the animated car, not at the latest server point
    const done = traveledCoords.length > 1 ? traveledCoords.length - 1 : traveledCoords.length;
    const lastPt = done > 0 ? traveledCoords[done - 1] : null;
    const connectTail = lastPt && distanceMeters({ lat: lastPt[0], lon: lastPt[1] }, pose) <= TAIL_MAX_GAP_METERS;
    view.setTail(connectTail ? [lastPt, here] : []);

    if (fullRouteCoords.length > 1) {
      const ahead = routeAhead(pose, fullRouteCoords, lastRouteIdx);
      view.setRouteHead([here, fullRouteCoords[ahead.next]]);
      if (ahead.index !== lastRouteIdx) {
        lastRouteIdx = ahead.index;
        view.setRoute(fullRouteCoords.slice(ahead.next));
      }
    }
  }

  function step(now) {
    const pose = tracker.sample(now);
    if (!pose) {
      animFrameId = null;
      return;
    }
    drawCar(pose);
    const turning = autoFollow && view.follow(moving, now);
    animFrameId = !pose.done || turning ? requestAnimationFrame(step) : null;
  }

  function moveVehicle(lat, lon, heading, isDriving) {
    const now = performance.now();
    const update = tracker.setTarget(lat, lon, heading, now);
    if (update.changed) {
      if (update.snapped) {
        moving = false;
      } else if (update.meters > MOVING_METERS) {
        moving = true;
      } else if (!isDriving) {
        moving = false;
      }
    }
    const pose = tracker.sample(now);
    if (firstFix || (update.snapped && autoFollow)) {
      drawCar(pose);
      view.recenter(pose, false);
      firstFix = false;
    }
    if (update.changed && !animFrameId) {
      animFrameId = requestAnimationFrame(step);
    }
  }

  function stopAnimation() {
    if (animFrameId) {
      cancelAnimationFrame(animFrameId);
      animFrameId = null;
    }
  }

  function initMap() {
    const embed = window.TESLAMAP_IS_EMBED || document.body.classList.contains('embed-mode');
    view = TMMapView.create({
      container: 'map',
      tileURL: window.TESLAMAP_TILE_URL || '',
      attribution: window.TESLAMAP_ATTRIBUTION || '',
      maxZoom: window.TESLAMAP_MAX_ZOOM || 19,
      vectorURL: window.TESLAMAP_VECTOR_URL || '',
      terrainURL: window.TESLAMAP_TERRAIN_URL || '',
      embed,
      carModelURL: window.TESLAMAP_CAR_MODEL_URL || '',
      carModelTurn: window.TESLAMAP_CAR_MODEL_TURN || 0,
      carModelCredit: window.TESLAMAP_CAR_MODEL_CREDIT || '',
      onUserMove: function () { setAutoFollow(false); }
    });
    window.__tm = view;

    const elUnavailable = document.getElementById('map-unavailable');
    if (elUnavailable && !view.available) elUnavailable.style.display = 'block';

    if (elRecenterBtn) {
      elRecenterBtn.addEventListener('click', recenterMap);
    }
    initMapButtons();

    if (window.ResizeObserver && elTelemetrySheet) {
      new ResizeObserver(function () {
        document.body.style.setProperty('--sheet-height', elTelemetrySheet.offsetHeight + 'px');
      }).observe(elTelemetrySheet);
    }

    if (token === 'admin') {
      fetch('/api/admin/zones').then(function(r) { return r.json(); }).then(updateSafeZones).catch(function() {});
    }
  }

  function initMapButtons() {
    const modeBtn = document.getElementById('btn-map-mode');
    if (modeBtn) {
      const label = function () {
        // The button names the mode it switches to
        modeBtn.querySelector('.map-mode-label').textContent = view.mode() === '3d' ? '2D' : '3D';
      };
      modeBtn.hidden = !view.has3D;
      modeBtn.addEventListener('click', function () {
        view.setMode(view.mode() === '3d' ? '2d' : '3d', autoFollow);
        label();
      });
      label();
    }

    const fullBtn = document.getElementById('btn-fullscreen');
    if (fullBtn) {
      fullBtn.hidden = !document.fullscreenEnabled;
      fullBtn.addEventListener('click', function () {
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(function () {});
        } else {
          document.documentElement.requestFullscreen().catch(function () {});
        }
      });
      document.addEventListener('fullscreenchange', function () {
        fullBtn.querySelector('.material-symbols-outlined').textContent = document.fullscreenElement ? 'fullscreen_exit' : 'fullscreen';
      });
    }
  }

  function updateSafeZones(zones) {
    if (view && zones) view.setZones(zones);
  }

  function recenterMap() {
    if (currentPose) {
      setAutoFollow(true);
      view.recenter(currentPose, true);
    }
  }

  function connectSSE() {
    const streamUrl = (token === 'admin') ? '/api/admin/stream' : ('/api/stream/' + encodeURIComponent(token));
    const eventSource = new EventSource(streamUrl);

    eventSource.onmessage = function (e) {
      try {
        let data = JSON.parse(e.data);
        if (token === 'admin' && data.status) {
          if (data.zones) {
            updateSafeZones(data.zones);
          }
          const st = data.status;
          const minsToArrival = (st.route && st.route.minutes_to_arrival != null) ? Math.round(st.route.minutes_to_arrival) : 0;
          let adminEta = '';
          if (minsToArrival > 0) {
            const arrDate = new Date(Date.now() + minsToArrival * 60000);
            adminEta = String(arrDate.getHours()).padStart(2, '0') + ':' + String(arrDate.getMinutes()).padStart(2, '0');
          }
          data = {
            state: st.state,
            latitude: st.latitude,
            longitude: st.longitude,
            heading: st.heading,
            speed: st.speed,
            battery_level: st.battery_level,
            in_safe_zone: false,
            teslamate_geofence: st.teslamate_geofence || '',
            car_model: st.car_model,
            car_color: st.car_color,
            has_active_route: st.has_active_route,
            destination: (st.route && st.route.destination) || '',
            eta: adminEta,
            distance_left_km: (st.route && st.route.distance_to_arrival_km != null) ? Math.round(st.route.distance_to_arrival_km * 10) / 10 : 0,
            minutes_left: minsToArrival,
            progress_pct: (st.route && st.route.initial_distance_km > 0) ? Math.min(100, Math.max(0, Math.round(((st.route.initial_distance_km - st.route.distance_to_arrival_km) / st.route.initial_distance_km) * 100))) : 0,
            route_coordinates: (st.route && st.route.coordinates) || [],
            traveled_coordinates: st.traveled_coordinates || []
          };
        }
        handleTelemetryUpdate(data);
      } catch (err) {
        console.error("Telemetry parse error", err);
      }
    };

    eventSource.addEventListener('pending', function (e) {
      if (elTelemetrySheet) elTelemetrySheet.style.display = 'none';
      if (elPendingCard) elPendingCard.style.display = 'block';
      try {
        const d = JSON.parse(e.data);
        if (d.starts_at && elPendingStartsAt) elPendingStartsAt.textContent = d.starts_at;
      } catch (err) {}
    });

    eventSource.addEventListener('expired', function () {
      eventSource.close();
      showExpiredScreen();
    });

    eventSource.onerror = function () {
      console.warn("SSE connection interrupted, retrying in 3s...");
      if (elStatusChip) {
        elStatusChip.innerHTML = `<span class="pulse-dot"></span><span>${I18n.t('reconnecting')}</span>`;
        elStatusChip.className = "m3-chip m3-chip-warning";
      }
    };
  }

  let lastTelemetry = null;

  function handleTelemetryUpdate(data) {
    lastTelemetry = data;
    if (elPendingCard) elPendingCard.style.display = 'none';
    if (elTelemetrySheet) elTelemetrySheet.style.display = 'block';

    // Draw the owner's model and paint, as reported by TeslaMate
    if (data.car_model || data.car_color) view.setLook(data.car_model || '', data.car_color || '');

    // 1. Safe Zone Check
    const serverCoords = data.traveled_coordinates || [];
    traveledCoords = serverCoords;
    view.setTraveled(serverCoords.length > 1 ? serverCoords.slice(0, -1) : serverCoords);

    if (data.in_safe_zone) {
      if (elSafeZoneAlert) elSafeZoneAlert.style.display = 'flex';
      stopAnimation();
      tracker.reset();
      currentPose = null;
      view.clear();
      lastRouteIdx = -1;
      // Keep the path traveled outside the zone, without a car
      view.setTraveled(serverCoords);
      if (elRecenterBar) elRecenterBar.classList.remove('visible');
      updateStatusChip(I18n.t('private_zone'), 'm3-chip m3-chip-warning');
      if (firstFix) {
        const shown = serverCoords.length > 1 ? serverCoords : (data.route_coordinates || []);
        if (shown.length > 1) {
          firstFix = false;
          view.fit(shown);
        }
      }
    } else {
      if (elSafeZoneAlert) elSafeZoneAlert.style.display = 'none';
      if (data.latitude != null && data.longitude != null && (data.latitude !== 0 || data.longitude !== 0)) {
        moveVehicle(data.latitude, data.longitude, data.heading, data.state === 'driving');
      }
    }

    // 2. Status Chip
    let statusText = I18n.t('parked');
    let statusClass = "m3-chip";
    if (data.state === 'driving') {
      statusText = data.speed != null ? `${Math.round(data.speed)} km/h` : I18n.t('driving');
      statusClass = "m3-chip m3-chip-success";
    } else if (data.state === 'charging') {
      statusText = I18n.t('charging');
      statusClass = "m3-chip m3-chip-warning";
    }
    if (token === 'admin' && data.teslamate_geofence) {
      statusText += ` (${data.teslamate_geofence})`;
    }
    if (!data.in_safe_zone) {
      updateStatusChip(statusText, statusClass);
    }

    // 3. Battery
    if (data.battery_level != null && elBatBox && elBatVal) {
      elBatBox.style.display = 'block';
      elBatVal.textContent = Math.round(data.battery_level) + '%';
    }

    // 4. Active Route & Progress
    const routed = Boolean(data.has_active_route && data.destination);
    if (elTelemetrySheet) elTelemetrySheet.classList.toggle('no-route', !routed);
    if (routed) {
      if (elDestTitle) elDestTitle.textContent = data.destination;
      // ETA, computed here so that it reads in the viewer's time zone
      let etaStr = data.eta;
      if (data.minutes_left != null && data.minutes_left > 0) {
        etaStr = new Date(Date.now() + Math.round(data.minutes_left) * 60000)
          .toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      }
      if (elEtaVal) elEtaVal.textContent = etaStr || '--:--';

      // Remaining Time
      if (elMinVal) {
        if (data.minutes_left != null && !Number.isNaN(data.minutes_left) && data.minutes_left > 0) {
          const mins = Math.round(data.minutes_left);
          if (mins >= 60) {
            const h = Math.floor(mins / 60);
            const m = mins % 60;
            elMinVal.textContent = `${h}h${m < 10 ? '0' : ''}${m}`;
          } else {
            elMinVal.textContent = mins + ' ' + I18n.t('min_unit');
          }
        } else {
          elMinVal.textContent = '--';
        }
      }

      // Distance Left
      if (elDistVal) {
        if (data.distance_left_km != null && !Number.isNaN(data.distance_left_km)) {
          const distNum = Number(data.distance_left_km);
          elDistVal.textContent = distNum.toFixed(1) + ' ' + I18n.t('km_unit');
        } else {
          elDistVal.textContent = '--';
        }
      }

      const pct = data.progress_pct != null ? data.progress_pct : 0;
      if (elProgressPct) elProgressPct.textContent = pct + '%';
      if (elProgressBar) elProgressBar.style.width = pct + '%';

      // Route polyline: the part ahead of the car, then the destination pin
      const coords = data.route_coordinates;
      if (coords && coords.length > 1) {
        const last = coords.length - 1;
        const isNew = fullRouteCoords.length !== coords.length ||
          fullRouteCoords[0][0] !== coords[0][0] ||
          fullRouteCoords[last][0] !== coords[last][0];
        if (isNew) {
          fullRouteCoords = coords;
          lastRouteIdx = -1;
        }
        if (currentPose) {
          drawCar(currentPose);
        } else {
          view.setRoute(fullRouteCoords);
        }
        view.setDestination(coords[last]);
      }
    } else {
      if (elDestTitle) elDestTitle.textContent = I18n.t('free_nav');
      if (elEtaVal) elEtaVal.textContent = "--:--";
      if (elMinVal) elMinVal.textContent = "--";
      if (elDistVal) elDistVal.textContent = "--";
      if (elProgressPct) elProgressPct.textContent = "0%";
      if (elProgressBar) elProgressBar.style.width = "0%";
      fullRouteCoords = [];
      lastRouteIdx = -1;
      view.setRoute([]);
      view.setRouteHead([]);
      view.setDestination(null);
    }
  }

  function updateStatusChip(text, className) {
    if (elStatusChip) {
      const dot = document.createElement('span');
      dot.className = 'pulse-dot';
      const label = document.createElement('span');
      label.textContent = text;
      elStatusChip.replaceChildren(dot, label);
      elStatusChip.className = className;
    }
  }

  function showExpiredScreen() {
    stopAnimation();
    if (elTelemetrySheet) elTelemetrySheet.style.display = 'none';
    if (elRecenterBar) elRecenterBar.classList.remove('visible');
    if (elPendingCard) elPendingCard.style.display = 'none';

    if (window.TESLAMAP_IS_DEFINITELY_CLOSED) {
      if (elExpiredCard) elExpiredCard.style.display = 'none';
      if (elClosedCard) elClosedCard.style.display = 'block';
      tracker.reset();
      currentPose = null;
      view.clear();
      return;
    }

    if (elClosedCard) elClosedCard.style.display = 'none';
    if (elExpiredCard) elExpiredCard.style.display = 'block';

    // Render trip summary stats if available
    const telem = lastTelemetry || window.TESLAMAP_INITIAL_TELEMETRY;
    if (telem && telem.trip_summary && elTripSummarySection) {
      const summary = telem.trip_summary;
      elTripSummarySection.style.display = 'block';

      if (elSummaryDistance) {
        elSummaryDistance.textContent = (summary.total_distance_km !== undefined ? summary.total_distance_km.toFixed(1) : '0.0') + ' ' + I18n.t('km_unit');
      }

      if (elSummaryDuration) {
        const mins = summary.total_duration_minutes || 0;
        if (mins >= 60) {
          const h = Math.floor(mins / 60);
          const m = mins % 60;
          elSummaryDuration.textContent = `${h}h ${m < 10 ? '0' : ''}${m}m`;
        } else {
          elSummaryDuration.textContent = `${mins} ${I18n.t('min_unit')}`;
        }
      }

      if (elSummarySpeedBox && elSummarySpeed) {
        if (summary.avg_speed_kmh !== undefined && summary.avg_speed_kmh !== null) {
          elSummarySpeedBox.style.display = 'block';
          elSummarySpeed.textContent = Math.round(summary.avg_speed_kmh) + ' km/h';
        } else {
          elSummarySpeedBox.style.display = 'none';
        }
      }

      if (elSummaryArrivalBox && elSummaryArrival) {
        if (summary.completed_at) {
          elSummaryArrivalBox.style.display = 'block';
          elSummaryArrival.textContent = summary.completed_at;
        } else {
          elSummaryArrivalBox.style.display = 'none';
        }
      }
    }

    // Keep the car and the lines on the map, centred on the last known position
    if (telem && telem.latitude != null && telem.longitude != null && (telem.latitude !== 0 || telem.longitude !== 0)) {
      const pose = { lat: telem.latitude, lon: telem.longitude, heading: telem.heading || 0 };
      drawCar(pose);
      view.lookAt(pose);
      view.setTraveled(traveledCoords);
    }
  }

  function updateLangIndicator() {
    const ind = document.getElementById('lang-indicator');
    if (ind && window.I18n) {
      ind.textContent = I18n.getLang() === 'fr' ? 'FR' : 'EN';
    }
  }

  document.addEventListener('languageChanged', function () {
    updateLangIndicator();
    if (lastTelemetry) {
      handleTelemetryUpdate(lastTelemetry);
    }
    if (window.TESLAMAP_IS_EXPIRED || window.TESLAMAP_IS_DEFINITELY_CLOSED) {
      showExpiredScreen();
    }
  });

  document.addEventListener('DOMContentLoaded', function () {
    const langBtn = document.getElementById('btn-lang-toggle');
    if (langBtn) {
      langBtn.addEventListener('click', function () {
        const nextLang = I18n.getLang() === 'fr' ? 'en' : 'fr';
        I18n.setLang(nextLang);
      });
      updateLangIndicator();
    }

    initMap();

    if (window.TESLAMAP_IS_DEFINITELY_CLOSED) {
      showExpiredScreen();
      return;
    }

    // Render initial telemetry snapshot if provided by server (for both live and expired links)
    if (window.TESLAMAP_INITIAL_TELEMETRY) {
      handleTelemetryUpdate(window.TESLAMAP_INITIAL_TELEMETRY);
    }

    if (window.TESLAMAP_IS_EXPIRED) {
      showExpiredScreen();
      return;
    }

    if (window.TESLAMAP_IS_PENDING) {
      if (elTelemetrySheet) elTelemetrySheet.style.display = 'none';
      if (elRecenterBar) elRecenterBar.classList.remove('visible');
      if (elPendingCard) elPendingCard.style.display = 'block';
    }

    connectSSE();
  });
})();
