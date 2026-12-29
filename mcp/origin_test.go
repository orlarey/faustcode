package main

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// dialAs opens the WebSocket the way a page of the given origin would, and
// returns the connection, or the HTTP status of the refusal.
func dialAs(t *testing.T, url string, origins ...string) (*websocket.Conn, int) {
	t.Helper()
	h := http.Header{}
	for _, o := range origins {
		h.Add("Origin", o)
	}
	c, resp, err := websocket.DefaultDialer.Dial(url, h)
	if err != nil {
		if resp == nil {
			t.Fatalf("dial as %v: %v", origins, err)
		}
		return nil, resp.StatusCode
	}
	t.Cleanup(func() { c.Close() })
	return c, resp.StatusCode
}

func startWS(t *testing.T, allowed ...string) string {
	t.Helper()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	s := NewWSServer(WSConfig{ContractVersion: "1.0.0", AllowedOrigins: allowed}, NewBridge(), log)
	srv := httptest.NewServer(s.srv.Handler)
	t.Cleanup(srv.Close)
	return "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws"
}

func TestOrigin_AcceptedAndRefused(t *testing.T) {
	url := startWS(t, "https://faust.example.org:8443")
	accepted := [][]string{
		nil, // a local program sends no Origin
		{"https://orlarey.github.io"},
		{"HTTPS://Orlarey.GitHub.io"},
		{"http://localhost:8080"},
		{"http://127.0.0.1:8181"},
		{"http://[::1]:8080"},
		{"https://faust.example.org:8443"},
	}
	refused := [][]string{
		{"https://evil.example"},
		{"null"},
		{""},
		{"http://orlarey.github.io"},
		{"https://orlarey.github.io:444"},
		{"https://orlarey.github.io.evil.example"},
		{"https://evil.orlarey.github.io"},
		{"https://orlarey.github.io@evil.example"},
		{"http://localhost.evil.example"},
		{"http://127.0.0.1.evil.example"},
		{"https://faust.example.org"},
		{"file://"},
		{"chrome-extension://abcdef"},
		{"https://orlarey.github.io", "https://evil.example"},
	}
	for _, o := range accepted {
		if _, code := dialAs(t, url, o...); code != http.StatusSwitchingProtocols {
			t.Errorf("origin %q: want accepted, got %d", o, code)
		}
	}
	for _, o := range refused {
		if _, code := dialAs(t, url, o...); code != http.StatusForbidden {
			t.Errorf("origin %q: want 403, got %d", o, code)
		}
	}
}

// A refused page must not disturb the tab that holds the seat.
func TestOrigin_RefusedPageDoesNotTakeTheSeat(t *testing.T) {
	url := startWS(t)
	tab, _ := dialAs(t, url, DefaultOrigin)
	_ = tab.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, _, err := tab.ReadMessage(); err != nil { // the hello frame
		t.Fatalf("hello: %v", err)
	}
	if _, code := dialAs(t, url, "https://evil.example"); code != http.StatusForbidden {
		t.Fatalf("want 403, got %d", code)
	}
	_ = tab.SetReadDeadline(time.Now().Add(300 * time.Millisecond))
	_, _, err := tab.ReadMessage()
	if websocket.IsCloseError(err, WSCloseSupersededByNewTab) {
		t.Fatalf("the refused page took the seat: %v", err)
	}
	if ne, ok := err.(interface{ Timeout() bool }); !ok || !ne.Timeout() {
		t.Fatalf("want a silent, open connection, got %v", err)
	}
}

func TestOrigin_Flag(t *testing.T) {
	var l originList
	for _, bad := range []string{"", "null", "*", "faust.example.org", "https://a.example/page", "ftp://a.example"} {
		if l.Set(bad) == nil {
			t.Errorf("--allow-origin %q: want an error", bad)
		}
	}
	if err := l.Set("https://A.example/"); err != nil || l.String() != "https://a.example" {
		t.Errorf("got %q, %v", l.String(), err)
	}
}
