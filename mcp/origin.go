// origin.go : which web pages may open the WebSocket (SC-5).
//
// Listening on loopback keeps other machines out, not other web pages : a
// WebSocket is exempt from the same-origin policy, so any site open in the
// user's browser can dial ws://127.0.0.1. Such a page would take the seat of
// the faustcode tab (PR-5), read the arguments of every tool call and forge
// the answers. The browser states the origin of the page in the Origin
// header, which a page cannot change : this is what we check.
package main

import (
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
)

// DefaultOrigin is the origin of the public webapp.
const DefaultOrigin = "https://orlarey.github.io"

// parseOrigin reduces "scheme://host[:port]" to lower case. It rejects
// anything else, "null" included : it is the origin of the sandboxed frames
// and of the file:// pages, which any site can produce.
func parseOrigin(s string) (*url.URL, error) {
	u, err := url.Parse(strings.ToLower(s))
	if err != nil {
		return nil, err
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" ||
		u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
		return nil, fmt.Errorf("%q is not an origin (expected scheme://host[:port])", s)
	}
	u.Path = ""
	return u, nil
}

// originList is the value of the repeatable --allow-origin flag.
type originList []string

func (l *originList) String() string { return strings.Join(*l, ",") }

func (l *originList) Set(s string) error {
	u, err := parseOrigin(s)
	if err != nil {
		return err
	}
	*l = append(*l, u.String())
	return nil
}

// originAllowed tells whether the request comes from a page we trust : the
// public webapp, a page served by this machine (development), or an origin
// added with --allow-origin. A request without Origin does not come from a
// web page but from a local program, which SC-4 deals with.
func originAllowed(r *http.Request, extra []string) bool {
	values := r.Header.Values("Origin")
	if len(values) == 0 {
		return true
	}
	if len(values) > 1 {
		return false
	}
	u, err := parseOrigin(values[0])
	if err != nil {
		return false
	}
	if ip := net.ParseIP(u.Hostname()); u.Hostname() == "localhost" || (ip != nil && ip.IsLoopback()) {
		return true
	}
	if u.String() == DefaultOrigin {
		return true
	}
	for _, o := range extra {
		if u.String() == o {
			return true
		}
	}
	return false
}
