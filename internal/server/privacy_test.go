package server

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"teslamap/internal/config"
	"teslamap/internal/database"
	"teslamap/internal/state"
)

func privacyServer(t *testing.T) (*Server, *database.DB, *state.StateManager) {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "privacy.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	sm := state.NewStateManager(nil, db)
	srv, err := NewServer(&config.Config{AdminPassword: "x", SessionSecret: "s"}, db, sm)
	if err != nil {
		t.Fatalf("new server: %v", err)
	}
	sm.UpdateLocation(45.1234567, 6.7654321, 0, 0)
	return srv, db, sm
}

func sharePage(srv *Server, token string) string {
	w := httptest.NewRecorder()
	srv.mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/share/"+token, nil))
	return w.Body.String()
}

func TestScheduledLinkHidesPosition(t *testing.T) {
	srv, db, _ := privacyServer(t)
	start := time.Now().UTC().Add(24 * time.Hour)
	link, err := db.CreateSharedLink("Later", &start, nil, false, true, true)
	if err != nil {
		t.Fatalf("create link: %v", err)
	}
	if body := sharePage(srv, link.Token); strings.Contains(body, "45.1234567") {
		t.Error("a scheduled link must not reveal the position before its window")
	}
}

func TestRevokedLinkHidesCurrentPosition(t *testing.T) {
	srv, db, _ := privacyServer(t)
	link, err := db.CreateSharedLink("Revoked", nil, nil, false, true, true)
	if err != nil {
		t.Fatalf("create link: %v", err)
	}
	if err := db.RevokeLink(link.ID); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	if body := sharePage(srv, link.Token); strings.Contains(body, "45.1234567") {
		t.Error("a revoked link must not reveal the current position")
	}
}
