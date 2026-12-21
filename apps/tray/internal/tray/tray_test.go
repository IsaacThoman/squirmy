package tray

import (
	"bytes"
	"image/png"
	"testing"

	"github.com/IsaacThoman/squirmy/apps/tray/internal/supervisor"
	relay "github.com/IsaacThoman/squirmy/packages/relay-go"
)

func TestMenuLabelForOS(t *testing.T) {
	tests := []struct {
		goos string
		in   string
		want string
	}{
		{"windows", "Connect & Remote Access…", "Connect && Remote Access…"},
		{"windows", "Admin & Host Settings…", "Admin && Host Settings…"},
		{"windows", "A & B & C", "A && B && C"},
		{"windows", "Open Squirmy Web", "Open Squirmy Web"},
		{"windows", "Start Server at Login", "Start Server at Login"},
		{"windows", "Quit Squirmy Server", "Quit Squirmy Server"},
		{"darwin", "Connect & Remote Access…", "Connect & Remote Access…"},
		{"darwin", "Admin & Host Settings…", "Admin & Host Settings…"},
		{"linux", "Connect & Remote Access…", "Connect & Remote Access…"},
		{"linux", "Admin & Host Settings…", "Admin & Host Settings…"},
	}
	for _, tc := range tests {
		if got := menuLabelForOS(tc.goos, tc.in); got != tc.want {
			t.Errorf("menuLabelForOS(%q, %q) = %q, want %q", tc.goos, tc.in, got, tc.want)
		}
	}
}

func TestStatusTitle(t *testing.T) {
	tests := []struct {
		name string
		snap supervisor.Snapshot
		want string
	}{
		{
			name: "running local",
			snap: supervisor.Snapshot{State: supervisor.StateRunning},
			want: "Squirmy Server — Running",
		},
		{
			name: "running remote",
			snap: supervisor.Snapshot{
				State:        supervisor.StateRunning,
				RelayEnabled: true,
				RelayStatus:  relay.Status{State: relay.StateConnected},
			},
			want: "Squirmy Server — Running (Remote)",
		},
		{
			name: "starting postgres",
			snap: supervisor.Snapshot{State: supervisor.StateStartingPG},
			want: "Squirmy Server — Starting…",
		},
		{
			name: "starting server",
			snap: supervisor.Snapshot{State: supervisor.StateStartingServer},
			want: "Squirmy Server — Starting…",
		},
		{
			name: "stopping",
			snap: supervisor.Snapshot{State: supervisor.StateStopping},
			want: "Squirmy Server — Stopping…",
		},
		{
			name: "error",
			snap: supervisor.Snapshot{State: supervisor.StateError},
			want: "Squirmy Server — Error",
		},
		{
			name: "stopped",
			snap: supervisor.Snapshot{State: supervisor.StateStopped},
			want: "Squirmy Server — Stopped",
		},
	}
	for _, tc := range tests {
		if got := statusTitle(tc.snap); got != tc.want {
			t.Errorf("statusTitle(%s) = %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestTemplateIconIsMonochromeAlphaCutout(t *testing.T) {
	if len(templateIconPNG) == 0 {
		t.Fatal("templateIconPNG is empty")
	}
	img, err := png.Decode(bytes.NewReader(templateIconPNG))
	if err != nil {
		t.Fatalf("decode templateIconPNG: %v", err)
	}
	b := img.Bounds()
	if b.Dx() != 44 || b.Dy() != 44 {
		t.Fatalf("templateIconPNG size = %dx%d, want 44x44", b.Dx(), b.Dy())
	}

	var transparent, opaque int
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			r, g, bl, a := img.At(x, y).RGBA()
			if a == 0 {
				transparent++
				continue
			}
			if a == 0xffff {
				opaque++
			}
			if r != 0 || g != 0 || bl != 0 {
				t.Fatalf("pixel (%d,%d) has non-black RGB (%d,%d,%d,a=%d); macOS template icon must be monochrome black + alpha", x, y, r, g, bl, a)
			}
		}
	}
	if transparent == 0 {
		t.Fatal("templateIconPNG has no transparent pixels; would render as a solid square")
	}
	if opaque == 0 {
		t.Fatal("templateIconPNG has no opaque pixels; would render invisible")
	}
}

func TestPlatformIconsEmbedded(t *testing.T) {
	if len(iconPNG) == 0 {
		t.Fatal("iconPNG is empty")
	}
	if len(iconICO) == 0 {
		t.Fatal("iconICO is empty")
	}
}
