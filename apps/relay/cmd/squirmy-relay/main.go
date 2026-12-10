package main

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"strings"
	"time"
)

var version = "dev"

func main() {
	if len(os.Args) < 2 {
		printUsage()
		os.Exit(2)
	}

	var err error
	switch os.Args[1] {
	case "serve":
		err = runServe(os.Args[2:])
	case "connect":
		err = runConnect(os.Args[2:])
	case "healthcheck":
		err = runHealthcheck(os.Args[2:])
	case "version", "-v", "--version":
		fmt.Printf("squirmy-relay %s\n", version)
		return
	case "-h", "--help", "help":
		printUsage()
		return
	default:
		fmt.Fprintf(os.Stderr, "unknown subcommand %q\n\n", os.Args[1])
		printUsage()
		os.Exit(2)
	}

	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(1)
	}
}

func printUsage() {
	fmt.Fprint(os.Stderr, `Usage: squirmy-relay <command> [options]

Commands:
  serve         Run the Squirmy relay server
  connect       Connect a local Squirmy server to a relay (headless client)
  healthcheck   Check local relay server /v1/health endpoint
  version       Print version information
`)
}

func runHealthcheck(args []string) error {
	addr := strings.TrimSpace(os.Getenv("RELAY_LISTEN_ADDR"))
	if len(args) > 0 && strings.TrimSpace(args[0]) != "" {
		addr = strings.TrimSpace(args[0])
	}
	if addr == "" {
		if os.Getenv("RELAY_TLS_CERT") != "" && os.Getenv("RELAY_TLS_KEY") != "" {
			addr = ":443"
		} else {
			addr = ":8080"
		}
	}

	scheme := "http"
	if os.Getenv("RELAY_TLS_CERT") != "" && os.Getenv("RELAY_TLS_KEY") != "" {
		scheme = "https"
	}

	url := addr
	if !strings.HasPrefix(url, "http://") && !strings.HasPrefix(url, "https://") {
		if strings.HasPrefix(url, ":") {
			url = "127.0.0.1" + url
		}
		url = scheme + "://" + url + "/v1/health"
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("healthcheck returned status %d", resp.StatusCode)
	}
	return nil
}
