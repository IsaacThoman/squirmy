module github.com/IsaacThoman/squirmy/apps/tray

go 1.26.0

replace github.com/IsaacThoman/squirmy/packages/relay-go => ../../packages/relay-go

require (
	fyne.io/systray v1.12.2
	github.com/IsaacThoman/squirmy/packages/relay-go v0.0.0-00010101000000-000000000000
	github.com/skip2/go-qrcode v0.0.0-20200617195104-da1b6568686e
	golang.org/x/sys v0.50.0
)

require (
	github.com/coder/websocket v1.8.13 // indirect
	github.com/godbus/dbus/v5 v5.1.0 // indirect
	github.com/hashicorp/yamux v0.1.2 // indirect
)
