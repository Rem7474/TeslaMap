// TeslaMap - Map rendering and camera (MapLibre GL)
(function (root) {
  const { shortestTurn, splitTrack, sunPosition } = root.TMMotion;
  const PITCH_3D = 68;          // high enough for the horizon and sky to show
  const ZOOM = { '2d': 15, '3d': 16.3 };
  const MODE_KEY = 'teslamap_map_mode';
  const TRACK_GAP_METERS = 500;

  const lngLat = p => [p[1], p[0]];
  const lineData = points => ({
    type: 'FeatureCollection',
    features: points && points.length > 1
      ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: points.map(lngLat) } }]
      : []
  });
  const traveledData = points => {
    const segments = splitTrack(points, TRACK_GAP_METERS);
    return {
      type: 'FeatureCollection',
      features: segments.length > 0
        ? [{ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: segments.map(seg => seg.map(lngLat)) } }]
        : []
    };
  };

  function zoneData(zones) {
    return {
      type: 'FeatureCollection',
      features: zones.map(z => {
        const ring = [];
        const dLat = z.radius_meters / 111320;
        const dLon = dLat / Math.cos(z.latitude * Math.PI / 180);
        for (let i = 0; i <= 64; i++) {
          const a = i / 64 * 2 * Math.PI;
          ring.push([z.longitude + dLon * Math.cos(a), z.latitude + dLat * Math.sin(a)]);
        }
        return { type: 'Feature', properties: { name: z.name || '' }, geometry: { type: 'Polygon', coordinates: [ring] } };
      })
    };
  }

  function storedMode() {
    try { return localStorage.getItem(MODE_KEY) === '2d' ? '2d' : '3d'; } catch (e) { return '3d'; }
  }

  // Used when WebGL is unavailable: the trip panel keeps working without a map
  function noMap() {
    const noop = () => {};
    return {
      available: false, has3D: false, mode: () => '2d', setMode: noop, setLook: noop, setCar: noop, setTraveled: noop, setTail: noop,
      setRoute: noop, setRouteHead: noop, setDestination: noop, setZones: noop, follow: () => false, recenter: noop,
      lookAt: noop, fit: noop, clear: noop, heading: () => null
    };
  }

  // Beyond this, a tilted view would draw the destination pin floating in the sky
  const PIN_RANGE_3D = 4000;

  // options: { container, tileURL, attribution, maxZoom, vectorURL, terrainURL, embed, onUserMove }
  function create(options) {
    let map;
    const has3D = Boolean(options.vectorURL);
    let mode = has3D ? storedMode() : '2d';
    try {
      map = new maplibregl.Map({
        container: options.container,
        style: root.TMStyle.buildStyle(options),
        center: [2.5, 46.8],
        zoom: 5,
        maxZoom: Math.min(options.maxZoom || 19, 20),
        maxPitch: 75,
        attributionControl: false,
        canvasContextAttributes: { antialias: true }
      });
    } catch (err) {
      console.error('Map unavailable', err);
      return noMap();
    }

    // A user-supplied car model is often CC-BY: its author is credited with the map sources
    const credit = document.createElement('span');
    credit.textContent = options.carModelCredit || '';
    map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: credit.innerHTML || undefined }), 'bottom-right');
    // On the small admin preview the credits would cover the map: fold them behind
    // their button once MapLibre has opened them by itself
    const credits = options.embed && map.getContainer().querySelector('.maplibregl-ctrl-attrib');
    if (credits) {
      new MutationObserver((_, observer) => {
        if (!credits.classList.contains('maplibregl-compact-show')) return;
        observer.disconnect();
        credits.classList.remove('maplibregl-compact-show');
        credits.removeAttribute('open');
      }).observe(credits, { attributes: true, attributeFilter: ['class'] });
    }
    if (!options.embed) {
      map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
    }

    const car = root.TMCar.createCarLayer(options.embed ? 52 : 80, options.carModelURL, options.carModelTurn);
    const data = {};          // latest GeoJSON per source, applied once the style is ready
    let ready = false;
    let destination = null;
    let destinationPoint = null;
    let carPose = null;
    let interacting = false;
    let easing = false;
    let lastFrame = 0;

    const sent = {};          // last value of each source, to redraw only on a change
    function setData(source, value) {
      const key = JSON.stringify(value);
      if (sent[source] === key) return;
      sent[source] = key;
      data[source] = value;
      if (ready) map.getSource(source).setData(value);
    }

    function showDestination() {
      if (!destination) return;
      const far = mode === '3d' && carPose &&
        root.TMMotion.distanceMeters(carPose, { lat: destinationPoint[0], lon: destinationPoint[1] }) > PIN_RANGE_3D;
      destination.getElement().style.display = far ? 'none' : '';
    }

    function refreshSun() {
      if (!ready) return;
      const at = carPose || { lat: map.getCenter().lat, lon: map.getCenter().lng };
      const sun = sunPosition(Date.now(), at.lat, at.lon);
      const light = root.TMStyle.daylight(sun.elevation);
      root.TMStyle.applyDaylight(map, sun, options.tileURL);
      car.setSun(sun, light);
      // The panels follow the sun too, like the car's automatic theme
      document.body.classList.toggle('theme-night', light < 0.5);
    }

    function applyMode() {
      if (!ready) return;
      const threeD = mode === '3d';
      const vector = threeD || !options.tileURL;
      map.getStyle().layers.forEach(layer => {
        if (layer.id.startsWith('v-')) map.setLayoutProperty(layer.id, 'visibility', vector ? 'visible' : 'none');
        if (layer.id.startsWith('r-')) map.setLayoutProperty(layer.id, 'visibility', vector ? 'none' : 'visible');
      });
      if (options.terrainURL && has3D) map.setTerrain(threeD ? { source: 'dem', exaggeration: 1.2 } : null);
      refreshSun();
      showDestination();
    }

    // Keeps the car out from under the trip panel; in 3D it sits low to show the road ahead
    function padding() {
      const { clientWidth: w, clientHeight: h } = map.getContainer();
      const sheet = document.getElementById('telemetry-sheet');
      const visible = !options.embed && sheet && sheet.offsetHeight > 0;
      const mobile = w <= 640;
      return {
        top: mode === '3d' ? Math.round(h * (mobile ? 0.15 : 0.25)) : 0,
        bottom: visible && mobile ? sheet.offsetHeight : 0,
        left: visible && !mobile && w > 900 ? 424 : 0,
        right: 0
      };
    }

    function view(pose) {
      return {
        center: [pose.lon, pose.lat],
        pitch: mode === '3d' ? PITCH_3D : 0,
        bearing: mode === '3d' ? pose.heading : 0,
        padding: padding()
      };
    }

    function easeTo(camera, duration) {
      easing = true;
      map.easeTo(Object.assign({ duration }, camera));
      map.once('moveend', () => { easing = false; });
    }

    // Any gesture from the viewer releases the camera
    const release = e => { if (e.originalEvent) { easing = false; options.onUserMove(); } };
    ['dragstart', 'zoomstart', 'rotatestart', 'pitchstart'].forEach(name => map.on(name, release));
    // Camera updates pause while a pointer is down, otherwise they would cancel the gesture
    const canvas = map.getCanvasContainer();
    canvas.addEventListener('pointerdown', () => { interacting = true; });
    ['pointerup', 'pointercancel'].forEach(name => window.addEventListener(name, () => { interacting = false; }));
    canvas.addEventListener('wheel', () => options.onUserMove(), { passive: true });

    map.on('style.load', () => {
      ready = true;
      map.addLayer(car);
      Object.keys(data).forEach(source => map.getSource(source).setData(data[source]));
      applyMode();
    });
    setInterval(refreshSun, 60000);

    const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'zone-popup' });
    map.on('mousemove', 'zones-fill', e => popup.setLngLat(e.lngLat).setText(e.features[0].properties.name).addTo(map));
    map.on('mouseleave', 'zones-fill', () => popup.remove());

    return {
      available: true,
      has3D,
      mode: () => mode,

      setMode(next, following) {
        mode = next === '3d' && has3D ? '3d' : '2d';
        try { localStorage.setItem(MODE_KEY, mode); } catch (e) { /* private browsing */ }
        applyMode();
        const camera = following && carPose
          ? view(carPose)
          : { pitch: mode === '3d' ? PITCH_3D : 0, bearing: mode === '3d' ? map.getBearing() : 0 };
        if (following && carPose) camera.zoom = ZOOM[mode];
        easeTo(camera, 700);
      },

      setLook(model, color) { car.setLook(model, color); },

      setCar(pose) {
        const first = !carPose;
        carPose = pose;
        car.setPose(pose);
        if (first) refreshSun();
        showDestination();
      },

      setTraveled(points) { setData('traveled', traveledData(points)); },
      setTail(points) { setData('traveled-tail', lineData(points)); },
      setRoute(points) { setData('route', lineData(points)); },
      setRouteHead(points) { setData('route-head', lineData(points)); },
      setZones(zones) { setData('zones', zoneData(zones)); },

      setDestination(point) {
        if (!point) {
          if (destination) destination.remove();
          destination = null;
          return;
        }
        if (!destination) {
          const el = document.createElement('div');
          el.className = 'dest-pin';
          destination = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(lngLat(point)).addTo(map);
        } else {
          destination.setLngLat(lngLat(point));
        }
        destinationPoint = point;
        showDestination();
      },

      // Per-frame camera update while following. The bearing only turns while the car moves,
      // so a parked car never sets the view spinning. Returns true while still turning.
      follow(moving, now) {
        if (!carPose || interacting || easing) return false;
        const dt = Math.min(now - lastFrame, 100);
        lastFrame = now;
        const center = map.getCenter();
        let bearing = map.getBearing();
        let turn = 0;
        if (mode === '3d' && moving) {
          turn = shortestTurn(bearing, carPose.heading);
          bearing += turn * (1 - Math.exp(-dt / 700));
        }
        if (Math.abs(center.lng - carPose.lon) > 1e-7 || Math.abs(center.lat - carPose.lat) > 1e-7 || Math.abs(turn) > 0.5) {
          map.jumpTo({ center: [carPose.lon, carPose.lat], bearing, padding: padding() });
        }
        return Math.abs(turn) > 0.5;
      },

      recenter(pose, animate) {
        const camera = view(pose);
        camera.zoom = animate ? Math.max(map.getZoom(), ZOOM[mode]) : ZOOM[mode];
        if (animate) {
          easeTo(camera, 800);
        } else {
          map.jumpTo(camera);
        }
      },

      lookAt(pose) { map.jumpTo(view(pose)); },

      fit(points) {
        const bounds = new maplibregl.LngLatBounds();
        points.forEach(p => bounds.extend(lngLat(p)));
        map.fitBounds(bounds, { padding: 60, maxZoom: 15, animate: false });
      },

      clear() {
        carPose = null;
        car.setPose(null);
        ['traveled', 'traveled-tail', 'route', 'route-head'].forEach(s => setData(s, lineData([])));
        this.setDestination(null);
      },

      // Heading of the car on screen, used by the browser tests
      heading: () => (carPose ? carPose.heading : null)
    };
  }

  root.TMMapView = { create };
})(globalThis);
