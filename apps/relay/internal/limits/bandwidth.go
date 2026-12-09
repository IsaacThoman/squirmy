package limits

import (
	"context"
	"net"
	"sync"

	"golang.org/x/time/rate"
)

// BandwidthLimiter throttles aggregate Read/Write throughput across all streams
// of a tunnel.
type BandwidthLimiter struct {
	limiter *rate.Limiter
	burst   int
}

// NewBandwidthLimiter returns a limiter capped at bytesPerSecond. If
// bytesPerSecond <= 0, it returns nil (unlimited).
func NewBandwidthLimiter(bytesPerSecond int64) *BandwidthLimiter {
	if bytesPerSecond <= 0 {
		return nil
	}
	burst := int(bytesPerSecond / 4)
	if burst < 32*1024 {
		burst = 32 * 1024
	}
	if burst > 1<<20 {
		burst = 1 << 20
	}
	if int64(burst) > bytesPerSecond {
		burst = int(bytesPerSecond)
		if burst < 1024 {
			burst = 1024
		}
	}
	return &BandwidthLimiter{
		limiter: rate.NewLimiter(rate.Limit(bytesPerSecond), burst),
		burst:   burst,
	}
}

// Wait blocks until n bytes are permitted or ctx is canceled.
func (b *BandwidthLimiter) Wait(ctx context.Context, n int) error {
	if b == nil || n <= 0 {
		return nil
	}
	for n > 0 {
		chunk := n
		if chunk > b.burst {
			chunk = b.burst
		}
		if err := b.limiter.WaitN(ctx, chunk); err != nil {
			return err
		}
		n -= chunk
	}
	return nil
}

// ThrottledConn wraps a net.Conn with optional bandwidth throttling and byte
// accounting callbacks.
type ThrottledConn struct {
	net.Conn
	ctx       context.Context
	bandwidth *BandwidthLimiter
	onRead    func(int64)
	onWrite   func(int64)
	onClose   func()
	closeOnce sync.Once
}

// WrapConn wraps conn with bandwidth throttling and byte/close hooks.
func WrapConn(ctx context.Context, conn net.Conn, bw *BandwidthLimiter, onRead, onWrite func(int64), onClose func()) *ThrottledConn {
	return &ThrottledConn{
		Conn:      conn,
		ctx:       ctx,
		bandwidth: bw,
		onRead:    onRead,
		onWrite:   onWrite,
		onClose:   onClose,
	}
}

func (c *ThrottledConn) Read(p []byte) (int, error) {
	if c.bandwidth != nil && len(p) > c.bandwidth.burst {
		p = p[:c.bandwidth.burst]
	}
	n, err := c.Conn.Read(p)
	if n > 0 {
		if c.onRead != nil {
			c.onRead(int64(n))
		}
		if waitErr := c.bandwidth.Wait(c.ctx, n); waitErr != nil && err == nil {
			return n, waitErr
		}
	}
	return n, err
}

func (c *ThrottledConn) Write(p []byte) (int, error) {
	if c.bandwidth == nil {
		n, err := c.Conn.Write(p)
		if n > 0 && c.onWrite != nil {
			c.onWrite(int64(n))
		}
		return n, err
	}

	written := 0
	for len(p) > 0 {
		chunk := p
		if len(chunk) > c.bandwidth.burst {
			chunk = p[:c.bandwidth.burst]
		}
		if err := c.bandwidth.Wait(c.ctx, len(chunk)); err != nil {
			return written, err
		}
		n, err := c.Conn.Write(chunk)
		if n > 0 {
			written += n
			if c.onWrite != nil {
				c.onWrite(int64(n))
			}
		}
		if err != nil {
			return written, err
		}
		p = p[n:]
	}
	return written, nil
}

func (c *ThrottledConn) Close() error {
	err := c.Conn.Close()
	c.closeOnce.Do(func() {
		if c.onClose != nil {
			c.onClose()
		}
	})
	return err
}
