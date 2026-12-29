// TeslaMap - The car, drawn with three.js inside a MapLibre custom layer
(function (root) {
  const LENGTH = 4.7;       // metres
  const RAD = Math.PI / 180;

  function radialTexture(inner, outer) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d');
    const gradient = ctx.createRadialGradient(32, 32, 4, 32, 32, 32);
    gradient.addColorStop(0, inner);
    gradient.addColorStop(1, outer);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(canvas);
  }

  function flat(w, d, y, material) {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, d), material);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = y;
    return mesh;
  }

  // Fits a user-supplied model to the same footprint, wheels on the ground and front towards -z
  function fitModel(model, turn) {
    model.rotation.y = turn * RAD;
    const size = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
    // Cars are longer than wide: if this one lies along x, lay it along z
    if (size.x > size.z) model.rotation.y += Math.PI / 2;
    const holder = new THREE.Group();
    holder.add(model);
    holder.scale.setScalar(LENGTH / Math.max(size.x, size.z));
    const box = new THREE.Box3().setFromObject(holder);
    const centre = box.getCenter(new THREE.Vector3());
    holder.position.set(-centre.x, -box.min.y, -centre.z);
    return holder;
  }

  // onScreen: minimum length of the car on screen, in CSS pixels
  // modelURL, modelTurn: optional .glb replacing the built-in body, and its rotation in degrees
  function createCarLayer(onScreen, modelURL, modelTurn) {
    let map = null;
    let renderer = null;
    let pose = null;      // { lat, lon, heading }
    let daylight = 1;

    const scene = new THREE.Scene();
    const camera = new THREE.Camera();
    const car = new THREE.Group();
    let look = null;      // model and colour currently built
    let custom = false;   // a .glb has replaced the built-in body
    const hemi = new THREE.HemisphereLight(0xffffff, 0x3d4a33, 0.7);
    const sun = new THREE.DirectionalLight(0xfff2d6, 1);

    const shadow = flat(3.4, 6.2, 0.02, new THREE.MeshBasicMaterial({
      map: radialTexture('rgba(0,0,0,0.65)', 'rgba(0,0,0,0)'), transparent: true, depthWrite: false
    }));
    const halo = new THREE.Mesh(new THREE.RingGeometry(3.25, 3.42, 48),
      new THREE.MeshBasicMaterial({ color: 0x3e6ae1, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false }));
    halo.rotation.x = -Math.PI / 2;
    halo.position.y = 0.04;
    const beam = flat(6, 9, 0.05, new THREE.MeshBasicMaterial({
      map: radialTexture('rgba(255,240,200,0.7)', 'rgba(255,240,200,0)'), transparent: true, depthWrite: false
    }));
    beam.position.z = -6.2;

    const vehicle = new THREE.Group();
    vehicle.add(shadow, halo, beam, car);
    scene.add(vehicle, hemi, sun);

    function setLook(model, color) {
      const key = `${model}|${color}`;
      if (custom || key === look) return;
      look = key;
      car.children.slice().forEach(child => car.remove(child));
      car.add(root.TMCarModel.build({ model, color }));
      if (map) map.triggerRepaint();
    }
    setLook('', '');

    if (modelURL && THREE.GLTFLoader) {
      new THREE.GLTFLoader().load(modelURL, gltf => {
        custom = true;
        car.children.slice().forEach(child => car.remove(child));
        car.add(fitModel(gltf.scene, modelTurn || 0));
        if (map) map.triggerRepaint();
      }, undefined, err => console.error('Car model could not be loaded', err));
    }

    return {
      id: 'car-3d',
      type: 'custom',
      renderingMode: '3d',

      onAdd(mapInstance, gl) {
        map = mapInstance;
        renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
        renderer.autoClear = false;
      },

      setLook,

      setPose(next) {
        pose = next;
        if (map) map.triggerRepaint();
      },

      setSun(position, light) {
        daylight = light;
        const el = Math.max(position.elevation, 25) * RAD;
        const az = position.azimuth * RAD;
        sun.position.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
        sun.intensity = 0.25 + 0.75 * light;
        hemi.intensity = 0.55 + 0.25 * light;
        beam.visible = light < 0.5;
        if (map) map.triggerRepaint();
      },

      render(gl, args) {
        if (!pose) return;
        const altitude = map.getTerrain() ? (map.queryTerrainElevation([pose.lon, pose.lat]) || 0) : 0;
        const origin = maplibregl.MercatorCoordinate.fromLngLat([pose.lon, pose.lat], altitude);
        const metersPerPixel = 40075016.686 * Math.cos(pose.lat * RAD) / (512 * Math.pow(2, map.getZoom()));
        const scale = origin.meterInMercatorCoordinateUnits() * Math.max(1, onScreen * metersPerPixel / LENGTH);

        vehicle.rotation.y = -pose.heading * RAD;
        const model = new THREE.Matrix4()
          .makeTranslation(origin.x, origin.y, origin.z)
          .scale(new THREE.Vector3(scale, -scale, scale))
          .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
        camera.projectionMatrix = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix).multiply(model);

        renderer.resetState();
        renderer.clearDepth(); // the tracked car stays visible behind buildings and relief
        renderer.render(scene, camera);
      }
    };
  }

  root.TMCar = { createCarLayer };
})(globalThis);
