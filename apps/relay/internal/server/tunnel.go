package server

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httputil"
	"sync"
	"sync/atomic"
	"time"

	"github.com/IsaacThoman/squirmy/apps/relay/internal/limits"
	"github.com/hashicorp/yamux"
)

const proxyBufferSize = 32 * 1024

type syncBufferPool struct {
	pool sync.Pool
}

var proxyBufferPool = &syncBufferPool{
	pool: sync.Pool{
		New: func() any {
			return new([proxyBufferSize]byte)
		},
	},
}

func (p *syncBufferPool) Get() []byte {
	return p.pool.Get().(*[proxyBufferSize]byte)[:]
}

func (p *syncBufferPool) Put(b []byte) {
	if cap(b) == proxyBufferSize {
		p.pool.Put((*[proxyBufferSize]byte)(b[:proxyBufferSize]))
	}
}

var (
	errTooManyStreams = errors.New("tunnel concurrent stream limit reached")
	errTunnelClosed   = errors.New("tunnel session closed")
)

type activeTunnel struct {
	slug        string
	publicHost  string
	publicURL   string
	connectedAt time.Time

	session   *yamux.Session
	cancel    context.CancelFunc
	ctx       context.Context
	sem       chan struct{}
	bandwidth *limits.BandwidthLimiter
	transport *http.Transport
	proxy     *httputil.ReverseProxy
	closeOnce sync.Once

	activeStreams atomic.Int64
	bytesIn       atomic.Int64 // bytes sent from relay -> tunnel (client upload/request)
	bytesOut      atomic.Int64 // bytes received from tunnel -> relay (server response/stream)

	globalActiveStreams *atomic.Int64
	globalBytesIn       *atomic.Int64
	globalBytesOut      *atomic.Int64
}

func newActiveTunnel(
	parentCtx context.Context,
	slug string,
	publicHost string,
	publicURL string,
	publicScheme string,
	session *yamux.Session,
	maxStreams int,
	maxBytesPerSec int64,
	clientIPFn func(*http.Request) string,
	globalActiveStreams *atomic.Int64,
	globalBytesIn *atomic.Int64,
	globalBytesOut *atomic.Int64,
) *activeTunnel {
	ctx, cancel := context.WithCancel(parentCtx)
	t := &activeTunnel{
		slug:                slug,
		publicHost:          publicHost,
		publicURL:           publicURL,
		connectedAt:         time.Now().UTC(),
		session:             session,
		cancel:              cancel,
		ctx:                 ctx,
		sem:                 make(chan struct{}, maxStreams),
		bandwidth:           limits.NewBandwidthLimiter(maxBytesPerSec),
		globalActiveStreams: globalActiveStreams,
		globalBytesIn:       globalBytesIn,
		globalBytesOut:      globalBytesOut,
	}

	transport := &http.Transport{
		DialContext: func(dialCtx context.Context, _, _ string) (net.Conn, error) {
			return t.openStream(dialCtx)
		},
		DisableCompression:    true,
		ForceAttemptHTTP2:     false,
		MaxIdleConns:          16,
		MaxIdleConnsPerHost:   16,
		IdleConnTimeout:       30 * time.Second,
		ResponseHeaderTimeout: 5 * time.Minute,
		ExpectContinueTimeout: 1 * time.Second,
	}

	t.transport = transport
	t.proxy = &httputil.ReverseProxy{
		Transport:     transport,
		BufferPool:    proxyBufferPool,
		FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.Out.URL.Scheme = "http"
			pr.Out.URL.Host = publicHost
			pr.Out.Host = publicHost

			clientIP := clientIPFn(pr.In)
			pr.Out.Header.Set("X-Forwarded-For", clientIP)
			pr.Out.Header.Set("X-Real-IP", clientIP)
			pr.Out.Header.Set("X-Forwarded-Host", publicHost)

			proto := publicScheme
			if pr.In.TLS != nil {
				proto = "https"
			}
			pr.Out.Header.Set("X-Forwarded-Proto", proto)
			pr.Out.Header.Del("Forwarded")
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if errors.Is(err, context.Canceled) || r.Context().Err() != nil {
				return
			}
			if errors.Is(err, errTooManyStreams) {
				w.Header().Set("Retry-After", "1")
				writeProxyError(w, r, http.StatusServiceUnavailable, "too_many_streams",
					"Server Busy",
					"This Squirmy server has reached its concurrent connection limit. Please try again in a moment.")
				return
			}
			if errors.Is(err, errTunnelClosed) || t.session.IsClosed() {
				writeProxyError(w, r, http.StatusServiceUnavailable, "server_offline",
					"Server Offline",
					"This Squirmy server is currently offline.")
				return
			}
			writeProxyError(w, r, http.StatusBadGateway, "upstream_unavailable",
				"Server Unreachable",
				"The tunnel is connected, but the local Squirmy server did not respond.")
		},
	}

	return t
}

func (t *activeTunnel) openStream(ctx context.Context) (net.Conn, error) {
	if t.session.IsClosed() || t.ctx.Err() != nil {
		return nil, errTunnelClosed
	}

	select {
	case t.sem <- struct{}{}:
	default:
		return nil, errTooManyStreams
	}

	stream, err := t.session.OpenStream()
	if err != nil {
		<-t.sem
		if t.session.IsClosed() {
			return nil, errTunnelClosed
		}
		return nil, err
	}

	t.activeStreams.Add(1)
	t.globalActiveStreams.Add(1)

	onRead := func(n int64) {
		t.bytesOut.Add(n)
		t.globalBytesOut.Add(n)
	}
	onWrite := func(n int64) {
		t.bytesIn.Add(n)
		t.globalBytesIn.Add(n)
	}
	onClose := func() {
		t.activeStreams.Add(-1)
		t.globalActiveStreams.Add(-1)
		<-t.sem
	}

	// Bound bandwidth waits to the tunnel lifecycle context rather than the
	// dial context (which may be shorter or canceled separately).
	_ = ctx
	return limits.WrapConn(t.ctx, stream, t.bandwidth, onRead, onWrite, onClose), nil
}

func (t *activeTunnel) Close() {
	t.closeOnce.Do(func() {
		t.cancel()
		_ = t.session.Close()
		t.transport.CloseIdleConnections()
	})
}
