package state

import (
	"context"
	"encoding/json"
	"log"
	"math"
	"strings"
	"sync"
	"time"

	"teslamap/internal/database"
	"teslamap/internal/geofence"
	"teslamap/internal/routing"
)

type ActiveRoute struct {
	Destination       string      `json:"destination"`
	Latitude          float64     `json:"latitude"`
	Longitude         float64     `json:"longitude"`
	MinutesToArrival  float64     `json:"minutes_to_arrival"`
	DistanceToArrival float64     `json:"distance_to_arrival_km"`
	EnergyAtArrival   float64     `json:"energy_at_arrival"`
	InitialDistance   float64     `json:"initial_distance_km"`
	Coordinates       [][]float64 `json:"coordinates"` // [lat, lon]
	UpdatedAt         time.Time   `json:"updated_at"`
}

type VehicleState struct {
	State             string    `json:"state"` // "driving", "parked", "charging", "asleep", etc.
	Latitude          float64   `json:"latitude"`
	Longitude         float64   `json:"longitude"`
	Heading           float64   `json:"heading"`
	Speed             float64   `json:"speed"` // km/h
	BatteryLevel             float64   `json:"battery_level"`
	TeslaMateGeofence        string    `json:"teslamate_geofence,omitempty"`
	TeslaMateGeofenceEnabled bool      `json:"teslamate_geofence_enabled"`
	UpdatedAt                time.Time `json:"updated_at"`
	DataSource               string    `json:"data_source,omitempty"` // "mqtt", "mqtt_down" or "simulation"
	CarModel                 string    `json:"car_model,omitempty"`   // TeslaMate model: "S", "3", "X", "Y"
	CarColor                 string    `json:"car_color,omitempty"`   // TeslaMate exterior_color

	HasActiveRoute      bool         `json:"has_active_route"`
	Route               *ActiveRoute `json:"route,omitempty"`
	TraveledCoordinates [][]float64  `json:"traveled_coordinates,omitempty"`
}

// PublicTelemetry is the sanitized data sent over SSE to public links
type PublicTelemetry struct {
	State          string      `json:"state"`
	Latitude       *float64    `json:"latitude,omitempty"`
	Longitude      *float64    `json:"longitude,omitempty"`
	Heading        float64     `json:"heading"`
	Speed          *float64    `json:"speed,omitempty"`
	BatteryLevel   *float64    `json:"battery_level,omitempty"`
	InSafeZone     bool        `json:"in_safe_zone"`
	HasActiveRoute bool        `json:"has_active_route"`
	Destination    string      `json:"destination,omitempty"`
	CarModel       string      `json:"car_model,omitempty"`
	CarColor       string      `json:"car_color,omitempty"`
	ETA            string      `json:"eta,omitempty"`
	MinutesLeft    int         `json:"minutes_left,omitempty"`
	DistanceLeftKm float64     `json:"distance_left_km,omitempty"`
	ProgressPct    float64     `json:"progress_pct"`
	Coordinates         [][]float64  `json:"route_coordinates,omitempty"`
	TraveledCoordinates [][]float64  `json:"traveled_coordinates,omitempty"`
	TripSummary         *TripSummary `json:"trip_summary,omitempty"`
	UpdatedAt           string       `json:"updated_at"`
}

type TripSummary struct {
	TotalDistanceKm      float64  `json:"total_distance_km"`
	TotalDurationMinutes int      `json:"total_duration_minutes"`
	AvgSpeedKmh          *float64 `json:"avg_speed_kmh,omitempty"`
	CompletedAt          string   `json:"completed_at,omitempty"`
}

type TraveledPoint struct {
	Latitude  float64
	Longitude float64
	Timestamp time.Time
}

type lastDestinationInfo struct {
	Destination string
	Latitude    float64
	Longitude   float64
	ClearedAt   time.Time
}

type StateManager struct {
	mu                sync.RWMutex
	state             VehicleState
	router            routing.Router
	db                *database.DB
	subscribers       map[chan struct{}]struct{}
	subscribersMu     sync.Mutex
	lastDestination   *lastDestinationInfo
	parkGraceTimer    *time.Timer
	parkGraceTimerMu  sync.Mutex
	parkGraceDuration time.Duration
	traveledPoints           []TraveledPoint
	lastRouteCalc            time.Time
	routeRecalcInterval      time.Duration
	teslaMateGeofenceEnabled bool
}

func NewStateManager(r routing.Router, db *database.DB) *StateManager {
	tmEnabled := true
	if db != nil {
		tmEnabled = db.GetBoolSetting("teslamate_geofence_enabled", true)
	}
	return &StateManager{
		router:                   r,
		db:                       db,
		subscribers:              make(map[chan struct{}]struct{}),
		parkGraceDuration:        5 * time.Minute,
		routeRecalcInterval:      3 * time.Minute,
		teslaMateGeofenceEnabled: tmEnabled,
		state: VehicleState{
			State:                    "parked",
			TeslaMateGeofenceEnabled: tmEnabled,
			UpdatedAt:                time.Now(),
		},
	}
}

// SetRouteRecalcInterval configures minimum interval between route recalculations
func (sm *StateManager) SetRouteRecalcInterval(d time.Duration) {
	sm.mu.Lock()
	defer sm.mu.Unlock()
	sm.routeRecalcInterval = d
}

// SetParkGraceDuration configures the grace period before expiring links in free navigation mode
func (sm *StateManager) SetParkGraceDuration(d time.Duration) {
	sm.parkGraceTimerMu.Lock()
	defer sm.parkGraceTimerMu.Unlock()
	sm.parkGraceDuration = d
}

func (sm *StateManager) cancelParkGraceTimer() {
	sm.parkGraceTimerMu.Lock()
	defer sm.parkGraceTimerMu.Unlock()
	if sm.parkGraceTimer != nil {
		sm.parkGraceTimer.Stop()
		sm.parkGraceTimer = nil
		log.Println("[StateManager] Vehicle resumed driving: cancelled auto-expire grace timer.")
	}
}

func (sm *StateManager) startParkGraceTimer() {
	sm.parkGraceTimerMu.Lock()
	defer sm.parkGraceTimerMu.Unlock()

	if sm.parkGraceTimer != nil {
		return
	}

	duration := sm.parkGraceDuration
	if duration <= 0 {
		duration = 5 * time.Minute
	}

	sm.parkGraceTimer = time.AfterFunc(duration, func() {
		sm.parkGraceTimerMu.Lock()
		sm.parkGraceTimer = nil
		sm.parkGraceTimerMu.Unlock()

		sm.mu.RLock()
		currentState := sm.state.State
		sm.mu.RUnlock()

		if currentState != "driving" && currentState != "charging" {
			log.Printf("[StateManager] Auto-expire: vehicle remained %s for %v without active GPS route. Expiring links.\n", currentState, duration)
			sm.expireLinksNow()
		}
	})
}

func (sm *StateManager) expireLinksNow() {
	sm.cancelParkGraceTimer()
	if sm.db != nil {
		if links, err := sm.db.ListActiveExpireOnArrivalLinks(); err == nil {
			for _, link := range links {
				telemetry := sm.GetPublicTelemetry(&link)
				if b, err := json.Marshal(telemetry); err == nil {
					_ = sm.db.SaveLinkLastTelemetry(link.Token, string(b))
				}
			}
		}
		if err := sm.db.ExpireOnArrivalLinks(); err != nil {
			log.Printf("[StateManager] Error expiring arrival links: %v\n", err)
		}
	}
	sm.notifySubscribers()
}

func (sm *StateManager) HasActiveViewers() bool {
	sm.subscribersMu.Lock()
	defer sm.subscribersMu.Unlock()
	return len(sm.subscribers) > 0
}

func (sm *StateManager) HasActiveInterest() bool {
	return sm.HasActiveViewers()
}

func (sm *StateManager) TriggerRouteCalculation() {
	sm.mu.RLock()
	hasRoute := sm.state.HasActiveRoute && sm.state.Route != nil
	var carLat, carLon, destLat, destLon, distKm, mins float64
	var needsCalc bool
	if hasRoute {
		carLat = sm.state.Latitude
		carLon = sm.state.Longitude
		destLat = sm.state.Route.Latitude
		destLon = sm.state.Route.Longitude
		distKm = sm.state.Route.DistanceToArrival
		mins = sm.state.Route.MinutesToArrival
		coords := sm.state.Route.Coordinates
		if len(coords) <= 2 {
			needsCalc = true
		} else if carLat != 0 && carLon != 0 {
			interval := sm.routeRecalcInterval
			if interval <= 0 {
				interval = 3 * time.Minute
			}
			needsCalc = !isPointNearPolyline(carLat, carLon, coords, 350.0) && time.Since(sm.lastRouteCalc) >= interval
		}
	}
	sm.mu.RUnlock()

	if hasRoute && needsCalc && sm.router != nil && (carLat != 0 || carLon != 0) {
		log.Println("[StateManager] Viewer active: calculating route on-demand (lazy-loading)...")
		go sm.ensureRoutePolyline(carLat, carLon, destLat, destLon, distKm, mins)
	}
}

func (sm *StateManager) Subscribe() chan struct{} {
	ch := make(chan struct{}, 1)
	sm.subscribersMu.Lock()
	sm.subscribers[ch] = struct{}{}
	sm.subscribersMu.Unlock()
	sm.TriggerRouteCalculation()
	return ch
}

func (sm *StateManager) Unsubscribe(ch chan struct{}) {
	sm.subscribersMu.Lock()
	delete(sm.subscribers, ch)
	sm.subscribersMu.Unlock()
	close(ch)
}

func (sm *StateManager) notifySubscribers() {
	sm.subscribersMu.Lock()
	defer sm.subscribersMu.Unlock()
	for ch := range sm.subscribers {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

func (sm *StateManager) GetRawState() VehicleState {
	sm.mu.RLock()
	defer sm.mu.RUnlock()
	st := sm.state
	st.TeslaMateGeofenceEnabled = sm.teslaMateGeofenceEnabled
	if len(sm.traveledPoints) > 0 {
		coords := make([][]float64, 0, len(sm.traveledPoints))
		for _, pt := range sm.traveledPoints {
			coords = append(coords, []float64{pt.Latitude, pt.Longitude})
		}
		st.TraveledCoordinates = coords
	}
	return st
}

func (sm *StateManager) IsTeslaMateGeofenceEnabled() bool {
	sm.mu.RLock()
	defer sm.mu.RUnlock()
	return sm.teslaMateGeofenceEnabled
}

func (sm *StateManager) SetTeslaMateGeofenceEnabled(enabled bool) {
	sm.mu.Lock()
	sm.teslaMateGeofenceEnabled = enabled
	sm.state.TeslaMateGeofenceEnabled = enabled
	sm.state.UpdatedAt = time.Now()
	if sm.db != nil {
		_ = sm.db.SetBoolSetting("teslamate_geofence_enabled", enabled)
	}
	sm.mu.Unlock()
	sm.notifySubscribers()
}

func isChargingStop(destination string) bool {
	d := strings.ToLower(destination)
	return strings.Contains(d, "supercharg") ||
		strings.Contains(d, "ionity") ||
		strings.Contains(d, "fastned") ||
		strings.Contains(d, "electra") ||
		strings.Contains(d, "totalenergies") ||
		strings.Contains(d, "recharge") ||
		strings.Contains(d, "charger")
}

func (sm *StateManager) UpdateLocation(lat, lon, heading, speed float64) {
	sm.mu.Lock()
	sm.state.Latitude = lat
	sm.state.Longitude = lon
	sm.state.Heading = heading
	sm.state.Speed = speed
	sm.state.UpdatedAt = time.Now()
	routeActive := sm.state.HasActiveRoute && sm.state.Route != nil
	var destLat, destLon, distKm, mins float64
	var hasRouteCoords bool
	var isOffRoute bool
	if routeActive {
		destLat = sm.state.Route.Latitude
		destLon = sm.state.Route.Longitude
		distKm = sm.state.Route.DistanceToArrival
		mins = sm.state.Route.MinutesToArrival
		hasRouteCoords = len(sm.state.Route.Coordinates) > 2
		if hasRouteCoords && speed > 10.0 {
			isOffRoute = !isPointNearPolyline(lat, lon, sm.state.Route.Coordinates, 250.0)
		}
	}
	currentState := sm.state.State

	// Record traveled path coordinates if not inside safe zones
	if lat != 0 && lon != 0 {
		var safeZones []database.SafeZone
		if sm.db != nil {
			safeZones, _ = sm.db.ListSafeZones()
		}
		geoRes := geofence.CheckSafeZones(lat, lon, safeZones)
		inSafe := geoRes.IsInsideSafeZone || (sm.state.TeslaMateGeofence != "" && sm.teslaMateGeofenceEnabled)

		if !inSafe {
			n := len(sm.traveledPoints)
			if n == 0 || geofence.HaversineDistance(sm.traveledPoints[n-1].Latitude, sm.traveledPoints[n-1].Longitude, lat, lon) >= 15.0 {
				sm.traveledPoints = append(sm.traveledPoints, TraveledPoint{
					Latitude:  lat,
					Longitude: lon,
					Timestamp: time.Now(),
				})
				// Retain up to 24 hours of points, capped at 30,000 points
				cutoff := time.Now().Add(-24 * time.Hour)
				for len(sm.traveledPoints) > 0 && sm.traveledPoints[0].Timestamp.Before(cutoff) {
					sm.traveledPoints = sm.traveledPoints[1:]
				}
				if len(sm.traveledPoints) > 30000 {
					sm.traveledPoints = sm.traveledPoints[len(sm.traveledPoints)-30000:]
				}
			}
		}
	}
	sm.mu.Unlock()

	interval := sm.routeRecalcInterval
	if interval <= 0 {
		interval = 3 * time.Minute
	}

	// If route is active, calculate routing polyline if missing or if off-route (> 250m while driving)
	shouldReroute := !hasRouteCoords || (isOffRoute && time.Since(sm.lastRouteCalc) >= interval)
	if routeActive && sm.router != nil && shouldReroute && (sm.HasActiveViewers() || currentState == "driving") {
		if isOffRoute {
			log.Printf("[StateManager] Vehicle deviated from planned route (> 250m, autoroute/nationale switch, >= %v since last calc). Recalculating route...\n", interval)
		}
		go sm.ensureRoutePolyline(lat, lon, destLat, destLon, distKm, mins)
	}

	// If car is already parked and route is active, check if current location reached destination (ignore intermediate charging stops)
	if currentState == "parked" && routeActive {
		distMeters := geofence.HaversineDistance(lat, lon, destLat, destLon)
		if (distMeters <= 400 || (distKm > 0 && distKm <= 0.4)) && !isChargingStop(sm.state.Route.Destination) {
			sm.expireLinksNow()
		}
	}

	sm.notifySubscribers()
}

// SetCarAppearance records the model and paint; an empty value leaves the known one
func (sm *StateManager) SetCarAppearance(model, color string) {
	sm.mu.Lock()
	if model != "" {
		sm.state.CarModel = model
	}
	if color != "" {
		sm.state.CarColor = color
	}
	sm.mu.Unlock()
	sm.notifySubscribers()
}

// SetDataSource records where the telemetry comes from, shown on the admin page
func (sm *StateManager) SetDataSource(source string) {
	sm.mu.Lock()
	sm.state.DataSource = source
	sm.mu.Unlock()
	sm.notifySubscribers()
}

func (sm *StateManager) UpdateBattery(batteryLevel float64) {
	sm.mu.Lock()
	sm.state.BatteryLevel = batteryLevel
	sm.state.UpdatedAt = time.Now()
	sm.mu.Unlock()
	sm.notifySubscribers()
}

func (sm *StateManager) UpdateTeslaMateGeofence(name string) {
	sm.mu.Lock()
	clean := strings.TrimSpace(name)
	if strings.EqualFold(clean, "false") || strings.EqualFold(clean, "null") || strings.EqualFold(clean, "none") || clean == "<nil>" {
		clean = ""
	}
	sm.state.TeslaMateGeofence = clean
	sm.state.UpdatedAt = time.Now()
	sm.mu.Unlock()
	sm.notifySubscribers()
}

func (sm *StateManager) UpdateState(vehicleState string) {
	sm.mu.Lock()
	prev := sm.state.State
	sm.state.State = vehicleState
	sm.state.UpdatedAt = time.Now()

	carLat := sm.state.Latitude
	carLon := sm.state.Longitude
	hasRoute := sm.state.HasActiveRoute && sm.state.Route != nil
	var destLat, destLon, distKm float64
	var destName string
	if hasRoute {
		destLat = sm.state.Route.Latitude
		destLon = sm.state.Route.Longitude
		distKm = sm.state.Route.DistanceToArrival
		destName = sm.state.Route.Destination
	}
	lastDest := sm.lastDestination
	sm.mu.Unlock()

	// If vehicle resumed driving or started charging, cancel any pending grace timer
	if vehicleState == "driving" || vehicleState == "charging" {
		sm.cancelParkGraceTimer()
	}

	// Detect transition from driving to parked
	if prev == "driving" && vehicleState == "parked" {
		if hasRoute {
			// Case 1: Active GPS navigation route exists
			distMeters := geofence.HaversineDistance(carLat, carLon, destLat, destLon)
			if distMeters <= 400 || (distKm > 0 && distKm <= 0.4) {
				if isChargingStop(destName) {
					log.Printf("[StateManager] Vehicle parked at charging waypoint '%s' (dist: %.0fm). Keeping links active.\n", destName, distMeters)
				} else {
					log.Printf("[StateManager] Auto-expire: arrived at GPS destination '%s' (dist: %.0fm, remaining: %.1fkm). Expiring links immediately.\n", destName, distMeters, distKm)
					sm.expireLinksNow()
				}
			} else {
				log.Printf("[StateManager] Vehicle parked mid-trip (%.1fkm / %.0fm away from '%s'). Keeping links active.\n", distKm, distMeters, destName)
			}
		} else if lastDest != nil && !lastDest.ClearedAt.IsZero() && time.Since(lastDest.ClearedAt) < 5*time.Minute {
			// Case 2: Route was cleared right before parking and car is at destination
			distMeters := geofence.HaversineDistance(carLat, carLon, lastDest.Latitude, lastDest.Longitude)
			if distMeters <= 400 {
				if isChargingStop(lastDest.Destination) {
					log.Printf("[StateManager] Parked at recently completed charging waypoint '%s' (dist: %.0fm). Keeping links active.\n", lastDest.Destination, distMeters)
				} else {
					log.Printf("[StateManager] Auto-expire: parked at recently completed destination '%s' (dist: %.0fm). Expiring links immediately.\n", lastDest.Destination, distMeters)
					sm.expireLinksNow()
				}
			} else {
				log.Printf("[StateManager] Parked without active GPS route. Starting %v grace timer before expiring links.\n", sm.parkGraceDuration)
				sm.startParkGraceTimer()
			}
		} else {
			// Case 3: Free navigation (no active or recent GPS destination)
			log.Printf("[StateManager] Parked without active GPS route. Starting %v grace timer before expiring links.\n", sm.parkGraceDuration)
			sm.startParkGraceTimer()
		}
	}

	sm.notifySubscribers()
}

func (sm *StateManager) UpdateActiveRoute(destination string, lat, lon, minutes, distance, energy float64) {
	sm.mu.Lock()
	distance = math.Round(distance*10) / 10
	minutes = math.Round(minutes*10) / 10
	if destination == "" && lat == 0 && lon == 0 {
		if sm.state.HasActiveRoute && sm.state.Route != nil {
			sm.lastDestination = &lastDestinationInfo{
				Destination: sm.state.Route.Destination,
				Latitude:    sm.state.Route.Latitude,
				Longitude:   sm.state.Route.Longitude,
				ClearedAt:   time.Now(),
			}
		}
		sm.state.HasActiveRoute = false
		sm.state.Route = nil
		curState := sm.state.State
		carLat := sm.state.Latitude
		carLon := sm.state.Longitude
		lastDest := sm.lastDestination
		sm.mu.Unlock()

		// If car is already parked and route was just cleared at destination, check for auto-expire
		if curState == "parked" && lastDest != nil {
			distMeters := geofence.HaversineDistance(carLat, carLon, lastDest.Latitude, lastDest.Longitude)
			if distMeters <= 400 && !isChargingStop(lastDest.Destination) {
				log.Printf("[StateManager] Auto-expire: route cleared while parked at destination '%s' (dist: %.0fm). Expiring links.\n", lastDest.Destination, distMeters)
				sm.expireLinksNow()
			}
		}

		sm.notifySubscribers()
		return
	}

	sm.lastDestination = &lastDestinationInfo{
		Destination: destination,
		Latitude:    lat,
		Longitude:   lon,
	}

	isNewRoute := !sm.state.HasActiveRoute || sm.state.Route == nil || sm.state.Route.Destination != destination
	initialDist := distance
	var existingCoords [][]float64
	var distanceJump bool

	if isNewRoute {
		// Do NOT wipe sm.traveledPoints: traveled path remains continuous over the trip / multiple legs
	} else if sm.state.Route != nil {
		initialDist = sm.state.Route.InitialDistance
		existingCoords = sm.state.Route.Coordinates
		if sm.state.Route.DistanceToArrival > 0 && distance > 0 {
			diff := math.Abs(distance - sm.state.Route.DistanceToArrival)
			if diff >= 3.0 {
				distanceJump = true
			}
		}
	}

	if initialDist <= 0 || distance > initialDist {
		initialDist = distance
	}

	sm.state.HasActiveRoute = true
	sm.state.Route = &ActiveRoute{
		Destination:       destination,
		Latitude:          lat,
		Longitude:         lon,
		MinutesToArrival:  minutes,
		DistanceToArrival: distance,
		EnergyAtArrival:   energy,
		InitialDistance:   initialDist,
		Coordinates:       existingCoords,
		UpdatedAt:         time.Now(),
	}

	currentState := sm.state.State
	carLat := sm.state.Latitude
	carLon := sm.state.Longitude
	sm.mu.Unlock()

	interval := sm.routeRecalcInterval
	if interval <= 0 {
		interval = 3 * time.Minute
	}
	shouldCalc := isNewRoute || len(existingCoords) <= 2 || (distanceJump && time.Since(sm.lastRouteCalc) >= interval)
	if sm.router != nil && (carLat != 0 || carLon != 0) && shouldCalc && (sm.HasActiveViewers() || currentState == "driving") {
		if distanceJump {
			log.Printf("[StateManager] Tesla reported significant distance change (rerouted by Tesla, >= %v since last calc). Recalculating route polyline...\n", interval)
		}
		go sm.ensureRoutePolyline(carLat, carLon, lat, lon, distance, minutes)
	}

	sm.notifySubscribers()
}

func (sm *StateManager) ensureRoutePolyline(startLat, startLon, destLat, destLon, targetDistanceKm, targetMinutes float64) {
	if (startLat == 0 && startLon == 0) || (destLat == 0 && destLon == 0) {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()

	res, err := sm.router.CalculateRoute(ctx, startLat, startLon, destLat, destLon, targetDistanceKm, targetMinutes)
	if err != nil {
		log.Printf("[StateManager] Route calculation error: %v\n", err)
		return
	}
	if res != nil && len(res.Coordinates) > 0 {
		sm.mu.Lock()
		if sm.state.Route != nil {
			sm.state.Route.Coordinates = res.Coordinates
		}
		sm.lastRouteCalc = time.Now()
		sm.mu.Unlock()
		log.Printf("[StateManager] Route polyline successfully calculated (%d points)\n", len(res.Coordinates))
		sm.notifySubscribers()
	}
}

func isPointNearPolyline(lat, lon float64, coords [][]float64, maxDistanceMeters float64) bool {
	if len(coords) == 0 {
		return false
	}
	degThreshold := maxDistanceMeters / 111000.0
	degThresholdSq := degThreshold * degThreshold
	cosLat := math.Cos(lat * math.Pi / 180.0)

	for _, pt := range coords {
		if len(pt) < 2 {
			continue
		}
		dLat := lat - pt[0]
		dLon := (lon - pt[1]) * cosLat
		if (dLat*dLat + dLon*dLon) <= degThresholdSq {
			return true
		}
	}
	return false
}

func outsideSafeZones(coords [][]float64, zones []database.SafeZone) [][]float64 {
	if len(zones) == 0 {
		return coords
	}
	visible := make([][]float64, 0, len(coords))
	for _, pt := range coords {
		if len(pt) >= 2 && !geofence.CheckSafeZones(pt[0], pt[1], zones).IsInsideSafeZone {
			visible = append(visible, pt)
		}
	}
	return visible
}

// GetPublicTelemetry formats the current state for a shared link recipient
func (sm *StateManager) GetPublicTelemetry(link *database.SharedLink) PublicTelemetry {
	sm.mu.RLock()
	st := sm.state
	traveledPts := make([]TraveledPoint, len(sm.traveledPoints))
	copy(traveledPts, sm.traveledPoints)
	sm.mu.RUnlock()

	// Check safe zones
	var safeZones []database.SafeZone
	if sm.db != nil {
		safeZones, _ = sm.db.ListSafeZones()
	}

	geoResult := geofence.CheckSafeZones(st.Latitude, st.Longitude, safeZones)

	inTeslaMateGeofence := st.TeslaMateGeofence != "" && sm.teslaMateGeofenceEnabled
	inSafeZone := geoResult.IsInsideSafeZone || inTeslaMateGeofence
	now := time.Now()
	res := PublicTelemetry{
		State:          st.State,
		Heading:        st.Heading,
		InSafeZone:     inSafeZone,
		HasActiveRoute: st.HasActiveRoute,
		CarModel:       st.CarModel,
		CarColor:       st.CarColor,
		UpdatedAt:      st.UpdatedAt.Format(time.RFC3339),
	}

	// Filter traveled points for this link (respecting StartsAt and ExpiresAt validity)
	var filteredPts []TraveledPoint
	var traveledCoords [][]float64
	for _, pt := range traveledPts {
		if link.StartsAt != nil && pt.Timestamp.Before(*link.StartsAt) {
			continue
		}
		if link.ExpiresAt != nil && pt.Timestamp.After(*link.ExpiresAt) {
			continue
		}
		filteredPts = append(filteredPts, pt)
		traveledCoords = append(traveledCoords, []float64{pt.Latitude, pt.Longitude})
	}

	if len(traveledCoords) > 0 {
		res.TraveledCoordinates = traveledCoords
	}

	// Geofence obfuscation: if inside a safe zone or TeslaMate geofence, omit precise lat/lon
	if !inSafeZone {
		lat := st.Latitude
		lon := st.Longitude
		res.Latitude = &lat
		res.Longitude = &lon
	}

	// Calculate Trip Summary metrics
	var totalDistMeters float64
	for i := 1; i < len(filteredPts); i++ {
		totalDistMeters += geofence.HaversineDistance(filteredPts[i-1].Latitude, filteredPts[i-1].Longitude, filteredPts[i].Latitude, filteredPts[i].Longitude)
	}
	totalDistKm := totalDistMeters / 1000.0
	if st.Route != nil && st.Route.InitialDistance > 0 {
		covered := st.Route.InitialDistance - st.Route.DistanceToArrival
		if covered > totalDistKm {
			totalDistKm = covered
		}
	}

	var totalDurationMinutes int
	if len(filteredPts) >= 2 {
		startTime := filteredPts[0].Timestamp
		endTime := filteredPts[len(filteredPts)-1].Timestamp
		totalDurationMinutes = int(math.Round(endTime.Sub(startTime).Minutes()))
	} else if link.StartsAt != nil {
		totalDurationMinutes = int(math.Round(now.Sub(*link.StartsAt).Minutes()))
	}
	if totalDurationMinutes < 0 {
		totalDurationMinutes = 0
	}

	var avgSpeed *float64
	if link.ShowSpeed && totalDurationMinutes > 0 && totalDistKm > 0.1 {
		spd := math.Round((totalDistKm/(float64(totalDurationMinutes)/60.0))*10) / 10
		if spd > 0 && spd < 300 {
			avgSpeed = &spd
		}
	}

	completedAt := now.Format("15:04")
	if len(filteredPts) > 0 {
		completedAt = filteredPts[len(filteredPts)-1].Timestamp.Local().Format("15:04")
	}

	res.TripSummary = &TripSummary{
		TotalDistanceKm:      math.Round(totalDistKm*10) / 10,
		TotalDurationMinutes: totalDurationMinutes,
		AvgSpeedKmh:          avgSpeed,
		CompletedAt:          completedAt,
	}

	if link.ShowSpeed && !inSafeZone {
		spd := st.Speed
		res.Speed = &spd
	}

	if link.ShowBattery {
		bat := st.BatteryLevel
		res.BatteryLevel = &bat
	}

	if st.HasActiveRoute && st.Route != nil {
		res.Destination = st.Route.Destination
		res.MinutesLeft = int(math.Round(st.Route.MinutesToArrival))
		res.DistanceLeftKm = math.Round(st.Route.DistanceToArrival*10) / 10

		etaTime := now.Add(time.Duration(st.Route.MinutesToArrival) * time.Minute)
		res.ETA = etaTime.Format("15:04")

		// Calculate progress percent
		if st.Route.InitialDistance > 0 {
			pct := ((st.Route.InitialDistance - st.Route.DistanceToArrival) / st.Route.InitialDistance) * 100
			if pct < 0 {
				pct = 0
			}
			if pct > 100 {
				pct = 100
			}
			res.ProgressPct = math.Round(pct)
		}

		// The route starts where the car was when it was computed (often home):
		// nothing of it that lies in a protected zone leaves the server
		if !inSafeZone {
			res.Coordinates = outsideSafeZones(st.Route.Coordinates, safeZones)
		}
	}

	return res
}
