module github.com/IsaacThoman/squirmy/apps/relay

go 1.24

replace github.com/IsaacThoman/squirmy/packages/relay-go => ../../packages/relay-go

require (
	github.com/IsaacThoman/squirmy/packages/relay-go v0.0.0
	github.com/coder/websocket v1.8.13
	github.com/hashicorp/yamux v0.1.2
	go.etcd.io/bbolt v1.4.0
	golang.org/x/time v0.11.0
)

require golang.org/x/sys v0.29.0 // indirect
