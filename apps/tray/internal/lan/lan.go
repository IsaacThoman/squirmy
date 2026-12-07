package lan

import (
	"fmt"
	"net"
	"sort"
	"strings"

	qrcode "github.com/skip2/go-qrcode"
)

// Address describes a discovered local network IPv4 interface.
type Address struct {
	Interface string `json:"interface"`
	IP        string `json:"ip"`
	Preferred bool   `json:"preferred"`
}

// DiscoverIPv4 returns candidate LAN IPv4 addresses sorted with the most likely
// home/office LAN address first.
func DiscoverIPv4() []Address {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil
	}

	type scored struct {
		addr  Address
		score int
	}

	var results []scored
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			var ip net.IP
			switch v := a.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			if ip == nil {
				continue
			}
			ip4 := ip.To4()
			if ip4 == nil || ip4.IsLoopback() || ip4.IsLinkLocalUnicast() || ip4.IsLinkLocalMulticast() {
				continue
			}
			results = append(results, scored{
				addr: Address{
					Interface: iface.Name,
					IP:        ip4.String(),
				},
				score: scoreInterface(iface.Name, ip4),
			})
		}
	}

	sort.Slice(results, func(i, j int) bool {
		if results[i].score != results[j].score {
			return results[i].score > results[j].score
		}
		return results[i].addr.IP < results[j].addr.IP
	})

	out := make([]Address, 0, len(results))
	for i, r := range results {
		a := r.addr
		if i == 0 {
			a.Preferred = true
		}
		out = append(out, a)
	}
	return out
}

// BestIPv4 returns the highest-priority LAN IPv4 address, or empty string if none found.
func BestIPv4() string {
	addrs := DiscoverIPv4()
	if len(addrs) == 0 {
		return ""
	}
	return addrs[0].IP
}

func scoreInterface(name string, ip net.IP) int {
	lower := strings.ToLower(name)
	score := 0

	// Prefer standard private RFC1918 ranges.
	if ip[0] == 192 && ip[1] == 168 {
		score += 50
	} else if ip[0] == 10 {
		score += 40
	} else if ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31 {
		score += 30
	} else {
		score += 10
	}

	// Prefer primary Wi-Fi / Ethernet interfaces.
	switch {
	case strings.HasPrefix(lower, "en"), strings.HasPrefix(lower, "eth"),
		strings.HasPrefix(lower, "wlan"), strings.HasPrefix(lower, "wi-fi"),
		strings.HasPrefix(lower, "ethernet"):
		score += 30
	}

	// Penalize virtual, container, and tunnel interfaces.
	for _, bad := range []string{"docker", "br-", "veth", "utun", "tun", "tap", "tailscale", "wg", "vmnet", "vbox", "bridge", "awdl", "llw"} {
		if strings.Contains(lower, bad) {
			score -= 60
			break
		}
	}
	return score
}

// QRCodeSVG generates a clean, crisp SVG QR code for content.
func QRCodeSVG(content string) (string, error) {
	qr, err := qrcode.New(content, qrcode.Medium)
	if err != nil {
		return "", fmt.Errorf("generate qr: %w", err)
	}
	bitmap := qr.Bitmap()
	n := len(bitmap)
	if n == 0 {
		return "", fmt.Errorf("empty qr bitmap")
	}

	var b strings.Builder
	fmt.Fprintf(&b, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" shape-rendering="crispEdges" role="img" aria-label="QR code">`, n, n)
	b.WriteString(`<rect width="100%" height="100%" fill="#ffffff"/>`)
	b.WriteString(`<path fill="#111111" d="`)
	for y, row := range bitmap {
		for x, dark := range row {
			if dark {
				fmt.Fprintf(&b, "M%d,%dh1v1h-1z", x, y)
			}
		}
	}
	b.WriteString(`"/></svg>`)
	return b.String(), nil
}

// QRCodePNG generates a PNG QR code of the requested pixel size.
func QRCodePNG(content string, size int) ([]byte, error) {
	if size <= 0 {
		size = 256
	}
	return qrcode.Encode(content, qrcode.Medium, size)
}
