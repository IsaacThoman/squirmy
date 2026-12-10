package tray

import (
	_ "embed"
	"runtime"
)

//go:embed assets/favicon.ico
var iconICO []byte

//go:embed assets/squirmy-mark-64.png
var iconPNG []byte

func platformIcon() []byte {
	if runtime.GOOS == "windows" {
		return iconICO
	}
	return iconPNG
}
