package mqtt

import (
	"math"
	"testing"
	"time"

	"teslamap/internal/config"
	"teslamap/internal/state"
)

type fakeMessage struct {
	topic   string
	payload []byte
}

func (m fakeMessage) Duplicate() bool   { return false }
func (m fakeMessage) Qos() byte         { return 0 }
func (m fakeMessage) Retained() bool    { return false }
func (m fakeMessage) Topic() string     { return m.topic }
func (m fakeMessage) MessageID() uint16 { return 0 }
func (m fakeMessage) Payload() []byte   { return m.payload }
func (m fakeMessage) Ack()              {}

func newTestSubscriber() (*Subscriber, *state.StateManager) {
	sm := state.NewStateManager(nil, nil)
	cfg := &config.Config{TeslaMateCarID: "1"}
	return NewSubscriber(cfg, sm), sm
}

func sendMsg(sub *Subscriber, subTopic, payload string) {
	sub.handleMessage(nil, fakeMessage{
		topic:   "teslamate/cars/1/" + subTopic,
		payload: []byte(payload),
	})
}

func TestLocationTopicPreservesHeadingAndSpeed(t *testing.T) {
	sub, sm := newTestSubscriber()
	defer sub.Stop()

	sendMsg(sub, "heading", "315")
	sendMsg(sub, "speed", "128")
	sendMsg(sub, "location", `{"latitude":45.901,"longitude":6.123}`)

	st := sm.GetRawState()
	if st.Latitude != 45.901 || st.Longitude != 6.123 {
		t.Fatalf("expected (45.901, 6.123), got (%f, %f)", st.Latitude, st.Longitude)
	}
	if st.Heading != 315 {
		t.Errorf("expected heading 315 to be preserved, got %f", st.Heading)
	}
	if st.Speed != 128 {
		t.Errorf("expected speed 128 to be preserved, got %f", st.Speed)
	}

	// Next location tick without heading/speed must still preserve them
	sendMsg(sub, "location", `{"latitude":45.902,"longitude":6.122}`)
	st = sm.GetRawState()
	if st.Heading != 315 {
		t.Errorf("expected heading 315 after second location, got %f", st.Heading)
	}
	if st.Speed != 128 {
		t.Errorf("expected speed 128 after second location, got %f", st.Speed)
	}
}

func TestLocationTopicIgnoresLegacyLatLonStaircase(t *testing.T) {
	sub, sm := newTestSubscriber()
	defer sub.Stop()

	sendMsg(sub, "location", `{"latitude":45.9000,"longitude":6.1300}`)
	// Simulate TeslaMate also publishing legacy latitude/longitude around the next tick
	sendMsg(sub, "latitude", "45.9010")
	sendMsg(sub, "longitude", "6.1290")
	sendMsg(sub, "location", `{"latitude":45.9010,"longitude":6.1290}`)

	st := sm.GetRawState()
	if len(st.TraveledCoordinates) != 2 {
		t.Fatalf("expected exactly 2 traveled points (no phantom staircase point), got %d: %v", len(st.TraveledCoordinates), st.TraveledCoordinates)
	}
}

func TestLegacyLatLonPairedWithoutStaircase(t *testing.T) {
	sub, sm := newTestSubscriber()
	defer sub.Stop()

	// Initial pair
	sendMsg(sub, "latitude", "45.9000")
	sendMsg(sub, "longitude", "6.1300")

	// Diagonal move (~130m NW): latitude arrives first, then longitude
	sendMsg(sub, "latitude", "45.9010")
	sendMsg(sub, "longitude", "6.1290")

	st := sm.GetRawState()
	if len(st.TraveledCoordinates) != 2 {
		t.Fatalf("expected 2 atomic traveled points, got %d: %v", len(st.TraveledCoordinates), st.TraveledCoordinates)
	}
	if st.TraveledCoordinates[1][0] != 45.9010 || st.TraveledCoordinates[1][1] != 6.1290 {
		t.Errorf("unexpected second point: %v", st.TraveledCoordinates[1])
	}

	// Single-axis move (strictly North): flushed after debounce
	sendMsg(sub, "latitude", "45.9020")
	time.Sleep(80 * time.Millisecond)

	st = sm.GetRawState()
	if len(st.TraveledCoordinates) != 3 {
		t.Fatalf("expected 3 traveled points after single-axis debounce flush, got %d", len(st.TraveledCoordinates))
	}
}

func TestActiveRouteTeslaMateSchema(t *testing.T) {
	sub, sm := newTestSubscriber()
	defer sub.Stop()

	payload := `{
		"destination": "Kia - AGORA MOTORS",
		"energy_at_arrival": 52,
		"miles_to_arrival": 10.0,
		"minutes_to_arrival": 14.5,
		"traffic_minutes_delay": 0.0,
		"location": {
			"latitude": 45.9154,
			"longitude": 6.1298
		},
		"error": null
	}`
	sendMsg(sub, "active_route", payload)

	st := sm.GetRawState()
	if !st.HasActiveRoute || st.Route == nil {
		t.Fatalf("expected active route to be set")
	}
	if st.Route.Destination != "Kia - AGORA MOTORS" {
		t.Errorf("unexpected destination: %q", st.Route.Destination)
	}
	if st.Route.Latitude != 45.9154 || st.Route.Longitude != 6.1298 {
		t.Errorf("expected destination coords (45.9154, 6.1298), got (%f, %f)", st.Route.Latitude, st.Route.Longitude)
	}
	if math.Abs(st.Route.DistanceToArrival-16.1) > 0.05 {
		t.Errorf("expected ~16.1 km from 10 miles, got %f", st.Route.DistanceToArrival)
	}
	if st.Route.MinutesToArrival != 14.5 {
		t.Errorf("expected 14.5 min, got %f", st.Route.MinutesToArrival)
	}

	// Clearing route via TeslaMate error payload
	sendMsg(sub, "active_route", `{"error": "No active route available"}`)
	st = sm.GetRawState()
	if st.HasActiveRoute || st.Route != nil {
		t.Errorf("expected active route to be cleared on error payload")
	}
}

func TestActiveRouteLegacyFlatSchema(t *testing.T) {
	sub, sm := newTestSubscriber()
	defer sub.Stop()

	payload := `{
		"destination": "Lyon",
		"latitude": 45.75,
		"longitude": 4.85,
		"minutes_to_arrival": 60,
		"distance_to_arrival": 85.4,
		"energy_at_arrival": 40
	}`
	sendMsg(sub, "active_route", payload)

	st := sm.GetRawState()
	if !st.HasActiveRoute || st.Route == nil {
		t.Fatalf("expected active route to be set")
	}
	if st.Route.Latitude != 45.75 || st.Route.Longitude != 4.85 || st.Route.DistanceToArrival != 85.4 {
		t.Errorf("unexpected route: %+v", st.Route)
	}
}
