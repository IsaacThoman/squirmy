package tray

import (
	"bytes"
	"image/png"
	"testing"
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
		{"windows", "Open Squirmy", "Open Squirmy"},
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
