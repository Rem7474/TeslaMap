// TeslaMap - Model 3 / Model Y bodies, built from cross-sections (units: metres, front towards -z)
(function (root) {
  // Paint by TeslaMate exterior_color (marketing name or option code)
  const PAINTS = [
    [/stealth|pn00/i, 0x5c6066],
    [/midnightsilver|pmng/i, 0x42464d],
    [/quicksilver|silver|pn01|pmss/i, 0xb8bdc4],
    [/black|pbsb|px02/i, 0x1b1d21],
    [/blue|ppsb/i, 0x23479a],
    [/cherry|pr01/i, 0x6d1020],
    [/red|ppmr|pr00/i, 0xb3141c],
    [/white|ppsw/i, 0xf4f5f7]
  ];

  // Stations from tail to nose: [z, half width, sill height, shoulder height]
  // Cabin: [z, roof height, half width at the roof]
  const SHAPES = {
    3: {
      body: [[2.36, 0.62, 0.50, 0.86], [2.26, 0.80, 0.34, 0.99], [1.85, 0.90, 0.24, 1.05], [1.25, 0.93, 0.22, 1.02],
        [0.4, 0.90, 0.21, 0.97], [-0.55, 0.90, 0.21, 0.94], [-1.35, 0.93, 0.22, 0.90], [-1.95, 0.89, 0.24, 0.80],
        [-2.24, 0.78, 0.30, 0.70], [-2.36, 0.55, 0.42, 0.58]],
      cabin: [[1.95, 1.07, 0.66], [1.2, 1.34, 0.62], [0.35, 1.44, 0.63], [-0.35, 1.41, 0.63], [-1.3, 0.93, 0.76]]
    },
    Y: {
      body: [[2.37, 0.66, 0.52, 0.95], [2.28, 0.84, 0.38, 1.10], [1.85, 0.94, 0.28, 1.17], [1.25, 0.96, 0.26, 1.14],
        [0.4, 0.93, 0.25, 1.08], [-0.55, 0.93, 0.25, 1.04], [-1.35, 0.96, 0.26, 1.00], [-1.95, 0.92, 0.28, 0.90],
        [-2.25, 0.81, 0.34, 0.80], [-2.37, 0.58, 0.46, 0.66]],
      cabin: [[2.18, 1.16, 0.68], [1.55, 1.52, 0.65], [0.35, 1.63, 0.66], [-0.4, 1.58, 0.66], [-1.35, 1.03, 0.79]]
    }
  };

  function paintColor(name) {
    const match = PAINTS.find(([pattern]) => pattern.test(String(name || '').replace(/[\s_-]/g, '')));
    return match ? match[1] : 0xf4f5f7;
  }

  function quads(list, material) {
    const positions = [];
    list.forEach(([a, b, c, d]) => positions.push(...a, ...b, ...c, ...a, ...c, ...d));
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.computeVertexNormals();
    return new THREE.Mesh(geometry, material);
  }

  // Joins consecutive cross-sections; each ring goes around the car
  function loft(rings, material, caps) {
    const faces = [];
    for (let i = 0; i < rings.length - 1; i++) {
      const a = rings[i];
      const b = rings[i + 1];
      for (let j = 0; j < a.length; j++) {
        const k = (j + 1) % a.length;
        faces.push([a[j], a[k], b[k], b[j]]);
      }
    }
    if (caps) {
      [rings[0], rings[rings.length - 1]].forEach(ring => {
        const centre = ring.reduce((c, p) => [c[0] + p[0] / ring.length, c[1] + p[1] / ring.length, p[2]], [0, 0, 0]);
        ring.forEach((p, j) => faces.push([centre, p, ring[(j + 1) % ring.length], centre]));
      });
    }
    return quads(faces, material);
  }

  function box(w, h, d, x, y, z, material, yaw) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    mesh.rotation.y = yaw || 0;
    return mesh;
  }

  function wheel(x, z, radius, materials) {
    const group = new THREE.Group();
    const side = Math.sign(x);
    const disc = (r, width, offset, material, segments) => {
      const geometry = new THREE.CylinderGeometry(r, r, width, segments);
      geometry.rotateZ(Math.PI / 2);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.x = offset * side;
      group.add(mesh);
    };
    disc(radius + 0.07, 0.04, -0.075, materials.trim, 20);  // wheel arch
    disc(radius, 0.26, -0.01, materials.tyre, 20);
    disc(radius * 0.68, 0.05, 0.115, materials.rim, 20);    // aero cover
    disc(radius * 0.16, 0.05, 0.135, materials.trim, 10);
    group.position.set(x, radius, z);
    return group;
  }

  // options: { model: '3' | 'Y' | ..., color: TeslaMate exterior_color }
  function build(options) {
    // S and 3 share the sedan silhouette, X and Y the crossover one
    const shape = /^(y|x)/i.test(options.model || '') ? SHAPES.Y : SHAPES[3];
    const color = paintColor(options.color);
    const phong = (hex, shininess, specular) => new THREE.MeshPhongMaterial({
      color: hex, shininess, specular, flatShading: true, side: THREE.DoubleSide
    });
    const paint = phong(color, 60, 0x555555);
    const glass = phong(0x151c27, 120, 0x9fb0c4);
    const materials = {
      trim: phong(0x14161a, 8, 0x111111),
      tyre: phong(0x1c1e22, 8, 0x111111),
      rim: phong(0x9aa0a8, 80, 0x888888)
    };
    const lamp = new THREE.MeshBasicMaterial({ color: 0xeaf4ff, side: THREE.DoubleSide });
    const tail = new THREE.MeshBasicMaterial({ color: 0xd3121b, side: THREE.DoubleSide });
    const car = new THREE.Group();

    car.add(loft(shape.body.map(([z, w, sill, top]) => [
      [-w * 0.86, sill, z], [w * 0.86, sill, z], [w, sill + 0.2, z], [w, top - 0.16, z],
      [w * 0.9, top, z], [0, top + 0.035, z], [-w * 0.9, top, z], [-w, top - 0.16, z], [-w, sill + 0.2, z]
    ]), paint, true));

    // Greenhouse: windows all around under a tinted glass roof
    const shoulderAt = z => {
      const body = shape.body;
      for (let i = 0; i < body.length - 1; i++) {
        const [za, , , ya] = body[i];
        const [zb, , , yb] = body[i + 1];
        if (z <= za && z >= zb) return ya + (yb - ya) * (za - z) / (za - zb);
      }
      return body[0][3];
    };
    const cabin = shape.cabin.map(([z, roof, top]) => {
      const base = shoulderAt(z) - 0.02;
      return { z, base, roof: Math.max(roof, base + 0.02), bottom: 0.82, top };
    });
    car.add(loft(cabin.map(s => [
      [-s.bottom, s.base, s.z], [s.bottom, s.base, s.z], [s.top, s.roof, s.z], [0, s.roof + 0.03, s.z], [-s.top, s.roof, s.z]
    ]), glass, false));

    // Painted roof rails and pillars
    [-1, 1].forEach(side => {
      const rails = [];
      for (let i = 0; i < cabin.length - 1; i++) {
        const a = cabin[i];
        const b = cabin[i + 1];
        rails.push([[side * (a.top + 0.015), a.roof + 0.012, a.z], [side * (a.top - 0.07), a.roof + 0.022, a.z],
          [side * (b.top - 0.07), b.roof + 0.022, b.z], [side * (b.top + 0.015), b.roof + 0.012, b.z]]);
      }
      car.add(quads(rails, paint));
      const mid = cabin[2];
      car.add(quads([[[side * 0.828, mid.base, mid.z + 0.06], [side * 0.828, mid.base, mid.z - 0.04],
        [side * (mid.top + 0.008), mid.roof, mid.z - 0.04], [side * (mid.top + 0.008), mid.roof, mid.z + 0.06]]], materials.trim));
      // Mirrors sit at the foot of the windscreen
      car.add(box(0.2, 0.1, 0.14, side * 1.01, cabin[cabin.length - 1].base + 0.1, -0.98, paint));
    });

    // Sills, headlights, tail lamps and rear plate recess
    const nose = shape.body[shape.body.length - 3];
    const rear = shape.body[1];
    [-1, 1].forEach(side => {
      car.add(box(0.05, 0.14, 2.0, side * 0.9, shape.body[4][2] + 0.08, 0.05, materials.trim));
      car.add(box(0.36, 0.055, 0.16, side * 0.52, nose[3] - 0.015, nose[0] + 0.03, lamp, side * -0.42));
      car.add(box(0.34, 0.09, 0.1, side * 0.56, rear[3] - 0.1, rear[0] + 0.035, tail, side * 0.3));
    });
    car.add(box(0.95, 0.045, 0.04, 0, rear[3] - 0.08, rear[0] + 0.075, materials.trim));
    car.add(box(1.1, 0.16, 0.05, 0, shape.body[0][2] - 0.04, shape.body[0][0] - 0.03, materials.trim));

    [[-0.84, -1.45], [0.84, -1.45], [-0.84, 1.43], [0.84, 1.43]].forEach(([x, z]) => {
      car.add(wheel(x, z, shape === SHAPES.Y ? 0.37 : 0.34, materials));
    });
    return car;
  }

  root.TMCarModel = { build, paintColor };
})(globalThis);
