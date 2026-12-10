package relay

import (
	"errors"
	"testing"
)

func TestPlainHTTPOnlyForLoopbackRelays(t *testing.T) {
	cases := []struct {
		url string
		ok  bool
	}{
		{"https://relay.example.com", true},
		{"wss://relay.example.com", true},
		{"http://127.0.0.1:8080", true},
		{"http://[::1]:8080", true},
		{"http://relay.localhost:8080", true},
		{"http://relay.example.com", false},
		{"ws://relay.example.com", false},
		{"http://192.168.1.20:8080", false},
	}
	for _, c := range cases {
		_, httpErr := normalizeHTTPBaseURL(c.url)
		_, wsErr := tunnelWSURL(c.url, "demo-library")
		for _, err := range []error{httpErr, wsErr} {
			if c.ok && err != nil {
				t.Errorf("%s: unexpected error %v", c.url, err)
			}
			if !c.ok && !errors.Is(err, errInsecureRelay) {
				t.Errorf("%s: err = %v, want errInsecureRelay", c.url, err)
			}
		}
	}
}
