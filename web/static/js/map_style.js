// TeslaMap - MapLibre style: flat raster map (2D) and low-poly vector scene (3D)
(function (root) {
  const { smooth } = root.TMMotion;

  // [night, day] colours: the white and grey of the Tesla map
  const PALETTE = {
    ground: ['#1c1e22', '#ebecee'],
    residential: ['#212327', '#e6e7e9'],
    industrial: ['#24262a', '#dfe0e3'],
    farmland: ['#1e2121', '#e8eae4'],
    grass: ['#1c2520', '#d5e4cf'],
    wood: ['#1a251f', '#c3d8bd'],
    sand: ['#26261f', '#ece7d9'],
    ice: ['#33373d', '#ffffff'],
    water: ['#13212d', '#b5cfe8'],
    road: ['#3b3e44', '#ffffff'],
    roadMajor: ['#565a62', '#c9ced6'],
    roadCasing: ['#131416', '#c4c7cc'],
    rail: ['#34363b', '#b4b7bd'],
    building: ['#32353b', '#f6f7f8'],
    buildingTall: ['#3c4047', '#ffffff'],
    label: ['#a7a9ae', '#5c5e62'],
    halo: ['#17181b', '#ffffff']
  };

  const SKY = { night: '#101114', dusk: '#e6d5cc', day: '#cfe0f4' };

  function mix(a, b, t) {
    const pa = Number.parseInt(a.slice(1), 16);
    const pb = Number.parseInt(b.slice(1), 16);
    const channel = s => Math.round(((pa >> s) & 255) + (((pb >> s) & 255) - ((pa >> s) & 255)) * t);
    return '#' + [16, 8, 0].map(s => channel(s).toString(16).padStart(2, '0')).join('');
  }

  // 0 at night, 1 in full daylight
  function daylight(elevation) { return smooth(-6, 9, elevation); }

  function skyColor(elevation) {
    return elevation < 4
      ? mix(SKY.night, SKY.dusk, smooth(-8, 4, elevation))
      : mix(SKY.dusk, SKY.day, smooth(4, 16, elevation));
  }

  // Every daylight-dependent paint property: [layer, property, palette key]
  const PAINTS = [
    ['v-ground', 'background-color', 'ground'],
    ['v-residential', 'fill-color', 'residential'],
    ['v-industrial', 'fill-color', 'industrial'],
    ['v-farmland', 'fill-color', 'farmland'],
    ['v-grass', 'fill-color', 'grass'],
    ['v-wood', 'fill-color', 'wood'],
    ['v-sand', 'fill-color', 'sand'],
    ['v-ice', 'fill-color', 'ice'],
    ['v-water', 'fill-color', 'water'],
    ['v-waterway', 'line-color', 'water'],
    ['v-rail', 'line-color', 'rail'],
    ['v-road-casing', 'line-color', 'roadCasing'],
    ['v-road', 'line-color', 'road'],
    ['v-road-major', 'line-color', 'roadMajor'],
    ['v-road-label', 'text-color', 'label'],
    ['v-road-label', 'text-halo-color', 'halo'],
    ['v-place-label', 'text-color', 'label'],
    ['v-place-label', 'text-halo-color', 'halo']
  ];

  function rasterTiles(template) {
    const retina = root.devicePixelRatio > 1 ? '@2x' : '';
    const url = template.split('{r}').join(retina);
    return url.includes('{s}') ? ['a', 'b', 'c', 'd'].map(s => url.split('{s}').join(s)) : [url];
  }

  const emptyData = () => ({ type: 'FeatureCollection', features: [] });

  function byClass(sourceLayer, id, classes, color, extra) {
    return Object.assign({
      id, type: 'fill', source: 'omt', 'source-layer': sourceLayer,
      filter: ['match', ['get', 'class'], classes, true, false],
      paint: { 'fill-color': color }
    }, extra);
  }

  function roadWidth(scale) {
    const width = w => ['*', w * scale, ['match', ['get', 'class'],
      ['motorway', 'trunk'], 1.6, ['primary', 'secondary'], 1.25, ['tertiary', 'minor'], 1, 0.5]];
    return ['interpolate', ['exponential', 1.6], ['zoom'], 8, width(0.6), 14, width(4), 18, width(26)];
  }

  function vectorLayers() {
    const roads = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service', 'track'];
    const major = ['motorway', 'trunk', 'primary'];
    const line = { 'line-cap': 'round', 'line-join': 'round' };
    const road = (id, classes, minzoom, paint) => ({
      id, type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom,
      filter: ['match', ['get', 'class'], classes, true, false], layout: line, paint
    });
    return [
      { id: 'v-ground', type: 'background', paint: { 'background-color': PALETTE.ground[0] } },
      byClass('landuse', 'v-residential', ['residential', 'suburb', 'neighbourhood'], PALETTE.residential[0]),
      byClass('landuse', 'v-industrial', ['industrial', 'commercial', 'retail', 'railway'], PALETTE.industrial[0]),
      byClass('landcover', 'v-farmland', ['farmland'], PALETTE.farmland[0]),
      byClass('landcover', 'v-grass', ['grass', 'wetland'], PALETTE.grass[0]),
      byClass('landcover', 'v-wood', ['wood'], PALETTE.wood[0]),
      byClass('landcover', 'v-sand', ['sand', 'rock'], PALETTE.sand[0]),
      byClass('landcover', 'v-ice', ['ice'], PALETTE.ice[0]),
      {
        // Relief means nothing on a country-wide view and would load tile by tile
        id: 'v-hillshade', type: 'hillshade', source: 'dem-shade', minzoom: 8,
        paint: { 'hillshade-exaggeration': 0.35, 'hillshade-shadow-color': '#5c5e62', 'hillshade-highlight-color': '#ffffff' }
      },
      { id: 'v-water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': PALETTE.water[0] } },
      {
        id: 'v-waterway', type: 'line', source: 'omt', 'source-layer': 'waterway',
        paint: { 'line-color': PALETTE.water[0], 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.5, 16, 3] }
      },
      road('v-rail', ['rail', 'transit'], 11, { 'line-color': PALETTE.rail[0], 'line-width': 1.2, 'line-dasharray': [3, 2] }),
      road('v-road-casing', roads, 12, { 'line-color': PALETTE.roadCasing[0], 'line-width': roadWidth(1.25) }),
      road('v-road', roads.filter(c => !major.includes(c)), 10, { 'line-color': PALETTE.road[0], 'line-width': roadWidth(1) }),
      road('v-road-major', major, 5, { 'line-color': PALETTE.roadMajor[0], 'line-width': roadWidth(1) }),
      {
        id: 'v-building', type: 'fill-extrusion', source: 'omt', 'source-layer': 'building', minzoom: 13.5,
        paint: {
          'fill-extrusion-color': PALETTE.building[0],
          'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 13.5, 0, 14.5, ['coalesce', ['get', 'render_height'], 6]],
          'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
          'fill-extrusion-opacity': 0.92,
          'fill-extrusion-vertical-gradient': true
        }
      },
      {
        id: 'v-road-label', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 13,
        layout: {
          'symbol-placement': 'line', 'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']],
          'text-font': ['Noto Sans Regular'], 'text-size': 12
        },
        paint: { 'text-color': PALETTE.label[0], 'text-halo-color': PALETTE.halo[0], 'text-halo-width': 1.4 }
      },
      {
        id: 'v-place-label', type: 'symbol', source: 'omt', 'source-layer': 'place',
        filter: ['match', ['get', 'class'], ['city', 'town', 'village', 'suburb'], true, false],
        layout: {
          'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']],
          'text-font': ['Noto Sans Bold'], 'text-size': ['match', ['get', 'class'], 'city', 16, 13]
        },
        paint: { 'text-color': PALETTE.label[0], 'text-halo-color': PALETTE.halo[0], 'text-halo-width': 1.6 }
      }
    ];
  }

  // Trip overlays, drawn in both modes
  function overlayLayers() {
    const layout = { 'line-cap': 'round', 'line-join': 'round' };
    const line = (id, source, paint) => ({ id, type: 'line', source, layout, paint });
    const traveled = { 'line-color': '#8e8f94', 'line-width': 5, 'line-opacity': 0.85 };
    const casing = { 'line-color': '#1f3f9e', 'line-width': 9, 'line-opacity': 0.4 };
    const route = { 'line-color': '#3e6ae1', 'line-width': 5.5 };
    return [
      { id: 'zones-fill', type: 'fill', source: 'zones', paint: { 'fill-color': '#e82127', 'fill-opacity': 0.15 } },
      { id: 'zones-line', type: 'line', source: 'zones', paint: { 'line-color': '#e82127', 'line-width': 1.5, 'line-dasharray': [3, 3] } },
      line('traveled', 'traveled', traveled),
      line('traveled-tail', 'traveled-tail', traveled),
      line('route-casing', 'route', casing),
      line('route-head-casing', 'route-head', casing),
      line('route', 'route', route),
      line('route-head', 'route-head', route)
    ];
  }

  // cfg: { tileURL, attribution, maxZoom, vectorURL, terrainURL }
  function buildStyle(cfg) {
    const sources = {};
    if (cfg.tileURL) {
      sources.raster = { type: 'raster', tiles: rasterTiles(cfg.tileURL), tileSize: 256, maxzoom: cfg.maxZoom, attribution: cfg.attribution };
    }
    ['zones', 'traveled', 'traveled-tail', 'route', 'route-head'].forEach(id => {
      sources[id] = { type: 'geojson', data: emptyData() };
    });
    let layers = cfg.tileURL ? [
      { id: 'r-ground', type: 'background', paint: { 'background-color': '#ebecee' } },
      { id: 'r-tiles', type: 'raster', source: 'raster' }
    ] : [];
    if (cfg.vectorURL) {
      sources.omt = { type: 'vector', url: cfg.vectorURL };
      let scene = vectorLayers();
      if (cfg.terrainURL) {
        const dem = {
          type: 'raster-dem', tiles: [cfg.terrainURL], tileSize: 256, maxzoom: 14, encoding: 'terrarium',
          attribution: '<a href="https://registry.opendata.aws/terrain-tiles/">Terrain Tiles</a>'
        };
        sources.dem = dem;
        sources['dem-shade'] = Object.assign({}, dem);
      } else {
        scene = scene.filter(l => l.id !== 'v-hillshade');
      }
      if (cfg.tileURL) scene.forEach(l => { l.layout = Object.assign({ visibility: 'none' }, l.layout); });
      layers = layers.concat(scene);
    }
    return {
      version: 8,
      glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
      sources,
      layers: layers.concat(overlayLayers())
    };
  }

  const LIGHT_TILES = /light_all|light-v11|streets-v2\/|alidade_smooth\//;

  // Recolours the map, sky and building light for a sun position in degrees
  function applyDaylight(map, sun, tileURL) {
    const t = daylight(sun.elevation);
    if (map.getLayer('r-tiles') && LIGHT_TILES.test(tileURL)) {
      map.setPaintProperty('r-tiles', 'raster-brightness-max', 0.38 + 0.62 * t);
      map.setPaintProperty('r-tiles', 'raster-saturation', -0.4 * (1 - t));
    }
    const color = key => mix(PALETTE[key][0], PALETTE[key][1], t);
    PAINTS.forEach(([layer, property, key]) => {
      if (map.getLayer(layer)) map.setPaintProperty(layer, property, color(key));
    });
    if (map.getLayer('v-building')) {
      map.setPaintProperty('v-building', 'fill-extrusion-color',
        ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 6], 6, color('building'), 45, color('buildingTall')]);
    }
    const sky = skyColor(sun.elevation);
    const horizon = mix(sky, '#ffffff', 0.25 * t);
    // The camera padding leaves a strip above the horizon that the sky does not paint
    map.getContainer().style.backgroundColor = horizon;
    map.setSky({
      'sky-color': sky,
      'horizon-color': horizon,
      'fog-color': mix(sky, color('ground'), 0.35),
      'sky-horizon-blend': 0.7,
      'horizon-fog-blend': 0.6,
      'fog-ground-blend': 0.8,
      'atmosphere-blend': 0
    });
    map.setLight({
      anchor: 'map',
      position: [1.4, sun.elevation > 0 ? sun.azimuth : 315, sun.elevation > 0 ? Math.min(80, 90 - sun.elevation) : 40],
      // Warm only near the horizon: winter noon is low in Europe and must not look orange
      color: sun.elevation > 0 ? mix('#ffe1c4', '#ffffff', smooth(0, 14, sun.elevation)) : '#c5d0e8',
      intensity: 0.14 + 0.1 * t
    });
  }

  root.TMStyle = { buildStyle, applyDaylight, daylight };
})(globalThis);
