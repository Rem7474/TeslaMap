package mqtt

import (
	"encoding/json"
	"fmt"
	"log"
	"strconv"
	"strings"
	"sync"
	"time"

	paho "github.com/eclipse/paho.mqtt.golang"
	"teslamap/internal/config"
	"teslamap/internal/state"
)

const (
	milesToKm          = 1.609344
	legacyCoordFlushMs = 50 * time.Millisecond
)

type Subscriber struct {
	client       paho.Client
	stateManager *state.StateManager
	cfg          *config.Config

	mu                sync.Mutex
	currentLat        float64
	currentLon        float64
	currentHeading    float64
	currentSpeed      float64
	hasLat            bool
	hasLon            bool
	usesLocationTopic bool
	pendingLat        bool
	pendingLon        bool
	coordTimer        *time.Timer
}

func NewSubscriber(cfg *config.Config, sm *state.StateManager) *Subscriber {
	return &Subscriber{
		cfg:          cfg,
		stateManager: sm,
	}
}

func (s *Subscriber) Start() error {
	opts := paho.NewClientOptions()
	opts.AddBroker(s.cfg.MQTTBroker)
	opts.SetClientID(s.cfg.MQTTClientID)
	if s.cfg.MQTTUsername != "" {
		opts.SetUsername(s.cfg.MQTTUsername)
		opts.SetPassword(s.cfg.MQTTPassword)
	}

	opts.SetAutoReconnect(true)
	opts.SetMaxReconnectInterval(10 * time.Second)
	opts.SetKeepAlive(30 * time.Second)

	opts.OnConnect = func(c paho.Client) {
		log.Println("[MQTT] Connected to broker:", s.cfg.MQTTBroker)
		s.stateManager.SetDataSource("mqtt")
		topic := fmt.Sprintf("teslamate/cars/%s/#", s.cfg.TeslaMateCarID)
		if token := c.Subscribe(topic, 0, s.handleMessage); token.Wait() && token.Error() != nil {
			log.Printf("[MQTT] Failed to subscribe to %s: %v\n", topic, token.Error())
		} else {
			log.Printf("[MQTT] Subscribed to %s\n", topic)
		}
	}

	opts.OnConnectionLost = func(c paho.Client, err error) {
		log.Printf("[MQTT] Connection lost: %v\n", err)
		s.stateManager.SetDataSource("mqtt_down")
	}

	s.stateManager.SetDataSource("mqtt_down")
	s.client = paho.NewClient(opts)
	token := s.client.Connect()
	if token.WaitTimeout(5 * time.Second) && token.Error() != nil {
		log.Printf("[MQTT] Initial connection failed (%v), will retry in background\n", token.Error())
	}

	return nil
}

func (s *Subscriber) Stop() {
	s.mu.Lock()
	if s.coordTimer != nil {
		s.coordTimer.Stop()
		s.coordTimer = nil
	}
	s.mu.Unlock()
	if s.client != nil && s.client.IsConnected() {
		s.client.Disconnect(250)
	}
}

// flushLegacyCoords emits the buffered legacy latitude/longitude pair once both halves arrive
// or after a short debounce window (when moving strictly N/S or E/W so only one coordinate changes).
func (s *Subscriber) flushLegacyCoords() {
	s.mu.Lock()
	if s.coordTimer != nil {
		s.coordTimer.Stop()
		s.coordTimer = nil
	}
	if !s.hasLat || !s.hasLon || (!s.pendingLat && !s.pendingLon) {
		s.mu.Unlock()
		return
	}
	s.pendingLat = false
	s.pendingLon = false
	lat, lon, heading, speed := s.currentLat, s.currentLon, s.currentHeading, s.currentSpeed
	s.mu.Unlock()

	s.stateManager.UpdateLocation(lat, lon, heading, speed)
}

func (s *Subscriber) scheduleLegacyFlushLocked() {
	if !s.hasLat || !s.hasLon {
		return
	}
	if s.pendingLat && s.pendingLon {
		if s.coordTimer != nil {
			s.coordTimer.Stop()
			s.coordTimer = nil
		}
		s.pendingLat = false
		s.pendingLon = false
		lat, lon, heading, speed := s.currentLat, s.currentLon, s.currentHeading, s.currentSpeed
		s.mu.Unlock()
		s.stateManager.UpdateLocation(lat, lon, heading, speed)
		s.mu.Lock()
		return
	}
	if s.coordTimer != nil {
		s.coordTimer.Stop()
	}
	s.coordTimer = time.AfterFunc(legacyCoordFlushMs, s.flushLegacyCoords)
}

func (s *Subscriber) handleMessage(client paho.Client, msg paho.Message) {
	topic := msg.Topic()
	payload := strings.TrimSpace(string(msg.Payload()))
	carPrefix := fmt.Sprintf("teslamate/cars/%s/", s.cfg.TeslaMateCarID)

	if !strings.HasPrefix(topic, carPrefix) {
		return
	}
	subTopic := strings.TrimPrefix(topic, carPrefix)

	switch subTopic {
	case "latitude":
		if val, err := strconv.ParseFloat(payload, 64); err == nil {
			s.mu.Lock()
			if !s.usesLocationTopic {
				s.currentLat = val
				s.hasLat = true
				s.pendingLat = true
				s.scheduleLegacyFlushLocked()
			}
			s.mu.Unlock()
		}
	case "longitude":
		if val, err := strconv.ParseFloat(payload, 64); err == nil {
			s.mu.Lock()
			if !s.usesLocationTopic {
				s.currentLon = val
				s.hasLon = true
				s.pendingLon = true
				s.scheduleLegacyFlushLocked()
			}
			s.mu.Unlock()
		}
	case "heading":
		if val, err := strconv.ParseFloat(payload, 64); err == nil {
			s.mu.Lock()
			s.currentHeading = val
			ready := s.hasLat && s.hasLon
			lat, lon, heading, speed := s.currentLat, s.currentLon, s.currentHeading, s.currentSpeed
			s.mu.Unlock()
			if ready {
				s.stateManager.UpdateLocation(lat, lon, heading, speed)
			}
		}
	case "speed":
		if val, err := strconv.ParseFloat(payload, 64); err == nil {
			s.mu.Lock()
			s.currentSpeed = val
			ready := s.hasLat && s.hasLon
			lat, lon, heading, speed := s.currentLat, s.currentLon, s.currentHeading, s.currentSpeed
			s.mu.Unlock()
			if ready {
				s.stateManager.UpdateLocation(lat, lon, heading, speed)
			}
		}
	case "battery_level":
		if val, err := strconv.ParseFloat(payload, 64); err == nil {
			s.stateManager.UpdateBattery(val)
		}
	case "state":
		s.stateManager.UpdateState(payload)
	case "model":
		s.stateManager.SetCarAppearance(payload, "")
	case "exterior_color":
		s.stateManager.SetCarAppearance("", payload)
	case "geofence":
		s.stateManager.UpdateTeslaMateGeofence(payload)
	case "location":
		// TeslaMate publishes {"latitude": ..., "longitude": ...} without heading/speed;
		// use pointers so missing fields never zero out currentHeading or currentSpeed.
		var loc struct {
			Latitude  *float64 `json:"latitude"`
			Longitude *float64 `json:"longitude"`
			Heading   *float64 `json:"heading"`
			Speed     *float64 `json:"speed"`
		}
		if err := json.Unmarshal(msg.Payload(), &loc); err == nil && loc.Latitude != nil && loc.Longitude != nil {
			s.mu.Lock()
			if s.coordTimer != nil {
				s.coordTimer.Stop()
				s.coordTimer = nil
			}
			s.usesLocationTopic = true
			s.pendingLat = false
			s.pendingLon = false
			s.currentLat = *loc.Latitude
			s.currentLon = *loc.Longitude
			s.hasLat = true
			s.hasLon = true
			if loc.Heading != nil {
				s.currentHeading = *loc.Heading
			}
			if loc.Speed != nil {
				s.currentSpeed = *loc.Speed
			}
			lat, lon, heading, speed := s.currentLat, s.currentLon, s.currentHeading, s.currentSpeed
			s.mu.Unlock()
			s.stateManager.UpdateLocation(lat, lon, heading, speed)
		}
	case "active_route":
		if payload == "" || payload == "null" {
			s.stateManager.UpdateActiveRoute("", 0, 0, 0, 0, 0)
			return
		}
		var route struct {
			Destination string  `json:"destination"`
			Latitude    float64 `json:"latitude"`
			Longitude   float64 `json:"longitude"`
			Location    *struct {
				Latitude  float64 `json:"latitude"`
				Longitude float64 `json:"longitude"`
			} `json:"location"`
			MinutesToArrival  float64  `json:"minutes_to_arrival"`
			DistanceToArrival *float64 `json:"distance_to_arrival"`
			MilesToArrival    *float64 `json:"miles_to_arrival"`
			EnergyAtArrival   float64  `json:"energy_at_arrival"`
			Error             *string  `json:"error"`
		}
		if err := json.Unmarshal(msg.Payload(), &route); err == nil {
			if route.Error != nil && *route.Error != "" && route.Destination == "" {
				s.stateManager.UpdateActiveRoute("", 0, 0, 0, 0, 0)
				return
			}
			lat, lon := route.Latitude, route.Longitude
			if route.Location != nil && (route.Location.Latitude != 0 || route.Location.Longitude != 0) {
				lat = route.Location.Latitude
				lon = route.Location.Longitude
			}
			var distanceKm float64
			if route.MilesToArrival != nil {
				distanceKm = *route.MilesToArrival * milesToKm
			} else if route.DistanceToArrival != nil {
				distanceKm = *route.DistanceToArrival
			}
			s.stateManager.UpdateActiveRoute(
				route.Destination,
				lat,
				lon,
				route.MinutesToArrival,
				distanceKm,
				route.EnergyAtArrival,
			)
		}
	}
}
