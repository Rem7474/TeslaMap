# TeslaMap 🚗🗺️

[![CI](https://github.com/Rem7474/TeslaMap/actions/workflows/ci.yml/badge.svg)](https://github.com/Rem7474/TeslaMap/actions/workflows/ci.yml)
[![Docker](https://github.com/Rem7474/TeslaMap/actions/workflows/release.yml/badge.svg)](https://github.com/Rem7474/TeslaMap/actions/workflows/release.yml)
[![Release](https://img.shields.io/github/v/release/Rem7474/TeslaMap)](https://github.com/Rem7474/TeslaMap/releases)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**TeslaMap** is a lightweight, self-contained **Go** application that lets you share the real-time location, navigation route, estimated arrival time (ETA), and trip progress of your **Tesla** connected to **TeslaMate**, using **secure, ephemeral URLs**.

The interface follows the white and grey look of the Tesla touchscreen, turns dark after sunset, and is optimized for smartphones.

---

## 📸 Screenshots

<p align="center">
  <img src="docs/screenshots/tracking-mobile.png" alt="Live Tracking Mobile View" width="28%" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="docs/screenshots/admin-desktop.png" alt="TeslaMap Admin Dashboard" width="65%" />
</p>

<p align="center">
  <img src="docs/screenshots/tracking-desktop.png" alt="Live Tracking Desktop View" width="65%" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="docs/screenshots/admin-mobile.png" alt="Mobile Admin Dashboard" width="28%" />
</p>

---

## ✨ Features

- **Battery-efficient real-time telemetry**: Passive MQTT ingestion from TeslaMate's Mosquitto broker without waking up or draining the vehicle's battery.
- **Ephemeral & Secure Share Links (`/share/:token`)**:
  - **Relative duration (TTL)**: 1h, 4h, 12h, 24h, 48h, or unlimited.
  - **Scheduled time slots**: Set precise start and end times (e.g. from 2:00 PM to 4:30 PM). Displays a countdown/pending screen prior to window start.
  - **Auto-expire on arrival**: Automatically revokes access as soon as the vehicle is parked at destination.
  - **Instant manual revocation**: One-click revocation or deletion from the admin dashboard.
- **Privacy & Geofencing (Safe Zones)**:
  - Define custom protected zones (e.g. Home, Work) with an adjustable radius in meters.
  - Exact GPS coordinates and live speed are automatically masked while the vehicle is inside a safe zone.
  - No part of the planned route inside a safe zone is sent to viewers.
  - Scheduled links reveal no position before their window; revoked links never show the current one.
- **3D live map**:
  - Buildings, relief, sky and lighting that follow the real position of the sun (day, dusk, night).
  - A Model 3 or Model Y body in your paint colour, as reported by TeslaMate (`model`, `exterior_color`).
  - Chase camera, one tap to switch to a 2D top view, and full screen.
- **Route Tracking & Dynamic Progress**:
  - Automatically fetches destination details from Tesla in-car GPS navigation (`active_route`).
  - Computes and plots the route polyline via **OpenRouteService**, **Mapbox Directions**, or **OSRM** with smart caching.
  - Real-time percentage progress bar, remaining distance, ETA, and estimated battery at destination.
- **Full Internationalization (i18n)**:
  - Built-in English and French translations.
  - Automatic language detection based on browser settings, with manual toggle.
- **Interface**:
  - Mobile-first public view with a bottom sheet that only shows what is known (no empty fields in free driving).
  - Responsive admin panel with live vehicle status cards, link management, and safe zone controls.
- **Single Static Binary**:
  - Frontend assets (HTML, CSS, JS, SVG icons) embedded directly via `go:embed`.
  - Zero-CGO pure Go SQLite storage (`modernc.org/sqlite`).
- **Multi-architecture Docker support**:
  - Prebuilt images available on GitHub Container Registry (GHCR) for `linux/amd64`, `linux/arm64`, and `linux/arm/v7` (ideal for Raspberry Pi).

---

## 🚀 Quick Start

### 1. Simulation Mode (Test without a car or TeslaMate)

Test the complete application locally with a simulated highway trip:

```bash
# Clone the repository
git clone https://github.com/Rem7474/TeslaMap.git
cd TeslaMap

# Run with simulator enabled
go run ./cmd/teslamap -simulate
```

Open your browser:
- **Admin Dashboard**: `http://localhost:8080/admin` (Default password: `admin123`)
- Create a share link and copy the URL to watch the Tesla drive in real time on the live map!

---

### 2. Docker Compose (Alongside TeslaMate)

Add the `teslamap` service to your existing TeslaMate `docker-compose.yml`:

```yaml
services:
  teslamap:
    image: ghcr.io/rem7474/teslamap:latest
    restart: unless-stopped
    ports:
      - "8080:8080"
    environment:
      - PORT=8080
      - DATABASE_PATH=/data/teslamap.db
      - MQTT_BROKER=tcp://mosquitto:1883
      - TESLAMATE_CAR_ID=1
      - ADMIN_PASSWORD=ChooseAStrongPassword!
      - ROUTING_PROVIDER=openrouteservice # options: openrouteservice, mapbox, osrm
      - ROUTING_API_KEY=your_free_api_key
      - SIMULATION_MODE=false
    volumes:
      - teslamap-data:/data
    networks:
      - default

volumes:
  teslamap-data:
```

Start the container:

```bash
docker compose up -d teslamap
```

---

## ⚙️ Environment Variables

| Variable | Description | Default |
| --- | --- | --- |
| `PORT` | HTTP server listening port | `8080` |
| `DATABASE_PATH` | Path to persistent SQLite database file | `data/teslamap.db` |
| `MQTT_BROKER` | Address of the Mosquitto MQTT broker | `tcp://localhost:1883` |
| `MQTT_CLIENT_ID` | MQTT client identifier | `teslamap` |
| `MQTT_USERNAME` | MQTT broker username (optional) | *(empty)* |
| `MQTT_PASSWORD` | MQTT broker password (optional) | *(empty)* |
| `TESLAMATE_CAR_ID` | Car ID in TeslaMate | `1` |
| `ADMIN_PASSWORD` | Password to access `/admin` dashboard | `admin123` |
| `SESSION_SECRET` | Secret key for signed session cookies | *(randomly generated)* |
| `ROUTING_PROVIDER` | Routing engine (`openrouteservice`, `mapbox`, `osrm`) | `osrm` |
| `ROUTING_API_KEY` | API key for OpenRouteService or Mapbox (`pk.xxx`) | *(empty)* |
| `MAP_PROVIDER` | Raster tiles for the 2D view (`cartodb`, `mapbox`, `maptiler`, `stadia`), used when a key is set | `cartodb` |
| `MAP_API_KEY` | API key for the 2D tile provider (auto-detected if `ROUTING_API_KEY` is a Mapbox key). Without it, 2D draws the keyless vector map | *(empty)* |
| `MAP_TILE_URL` | Custom raster tile URL template for the 2D view (optional) | *(empty)* |
| `MAP_3D_TILES_URL` | TileJSON of OpenMapTiles vector tiles for the 3D view, `off` to disable | `https://tiles.openfreemap.org/planet` |
| `MAP_TERRAIN_URL` | Terrarium elevation tiles for the relief, `off` to disable | AWS Terrain Tiles |
| `CAR_MODEL_PATH` | A `.glb` file drawn instead of the built-in car (no Draco compression) | *(empty)* |
| `CAR_MODEL_TURN` | Degrees to rotate that model if it does not face forward (e.g. `180`) | `0` |
| `CAR_MODEL_CREDIT` | Author credit shown on the map, required by CC-BY models | *(empty)* |
| `SIMULATION_MODE` | Enable simulated vehicle driving | `false` |

---

## 🛠️ Development & Testing

```bash
# Run unit and integration test suite
go test -v -race ./...
npm test

# Build standalone binary
go build -ldflags="-s -w" -o bin/teslamap ./cmd/teslamap
```

---

## 🗺️ Map data and libraries

Vector tiles from [OpenFreeMap](https://openfreemap.org) (© OpenMapTiles, data © OpenStreetMap contributors), elevation from [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/). Viewers' browsers request these tiles directly, so these services see which area is being watched. [MapLibre GL JS](https://maplibre.org) (BSD-3-Clause) and [three.js](https://threejs.org) (MIT) are embedded in the binary.

---

## 📄 License

This project is licensed under the [MIT License](LICENSE).
