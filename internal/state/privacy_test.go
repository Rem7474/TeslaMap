package state

import (
	"testing"

	"teslamap/internal/database"
)

func TestOutsideSafeZonesDropsProtectedRoutePoints(t *testing.T) {
	zones := []database.SafeZone{{Latitude: 48.0, Longitude: 2.0, RadiusMeters: 500}}
	route := [][]float64{{48.0, 2.0}, {48.001, 2.0}, {48.02, 2.0}, {48.04, 2.0}}

	got := outsideSafeZones(route, zones)

	if len(got) != 2 || got[0][0] != 48.02 {
		t.Errorf("expected only the two points outside the zone, got %v", got)
	}
}
