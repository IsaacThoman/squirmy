package relay

import (
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
)

const (
	minSlugLength = 3
	maxSlugLength = 42
)

var (
	// ErrInvalidSlug is returned when a slug violates syntax or length rules.
	ErrInvalidSlug = errors.New("invalid slug")
	// ErrReservedSlug is returned when a slug is reserved by the relay.
	ErrReservedSlug = errors.New("reserved slug")
)

var reservedSlugs = map[string]struct{}{
	"www":    {},
	"api":    {},
	"relay":  {},
	"admin":  {},
	"status": {},
	"health": {},
	"docs":   {},
	"mail":   {},
	"ftp":    {},
	"ns1":    {},
	"ns2":    {},
	"static": {},
	"cdn":    {},
}

var slugAdjectives = []string{
	"amber", "brisk", "calm", "cedar", "clear", "cobalt", "coral", "crisp",
	"dusky", "ember", "fern", "flint", "golden", "hazel", "indigo", "ivory",
	"jade", "linen", "lunar", "maple", "misty", "mossy", "ochre", "olive",
	"opal", "pearl", "pine", "quiet", "river", "rustic", "sable", "sage",
	"silver", "slate", "solar", "sonic", "steady", "stone", "sunny", "velvet",
	"warm", "willow",
}

var slugNouns = []string{
	"accent", "anthem", "arbor", "ballad", "beacon", "breeze", "cadence", "canyon",
	"chord", "chorus", "cove", "echo", "fable", "fjord", "glade", "groove",
	"harbor", "haze", "horizon", "island", "largo", "lyric", "meadow", "melody",
	"needle", "octave", "orbit", "prelude", "pulse", "record", "reef", "rhythm",
	"ridge", "signal", "sonata", "sound", "studio", "tempo", "timber", "treble",
	"valley", "vinyl",
}

const slugSuffixAlphabet = "abcdefghjkmnpqrstuvwxyz23456789"

// ValidateSlug checks that slug is 3-42 lowercase alphanumeric characters or
// hyphens, does not start or end with a hyphen, and is not reserved.
func ValidateSlug(slug string) error {
	if len(slug) < minSlugLength || len(slug) > maxSlugLength {
		return fmt.Errorf("%w: must be between %d and %d characters", ErrInvalidSlug, minSlugLength, maxSlugLength)
	}
	if slug[0] == '-' || slug[len(slug)-1] == '-' {
		return fmt.Errorf("%w: cannot start or end with a hyphen", ErrInvalidSlug)
	}
	for i := 0; i < len(slug); i++ {
		c := slug[i]
		isLower := c >= 'a' && c <= 'z'
		isDigit := c >= '0' && c <= '9'
		if !isLower && !isDigit && c != '-' {
			return fmt.Errorf("%w: must contain only lowercase letters, digits, and hyphens", ErrInvalidSlug)
		}
	}
	if _, reserved := reservedSlugs[slug]; reserved {
		return fmt.Errorf("%w: %q is reserved", ErrReservedSlug, slug)
	}
	return nil
}

// GenerateSlug creates a random, URL-safe, human-readable slug that satisfies ValidateSlug.
func GenerateSlug() string {
	adj := slugAdjectives[randIndex(len(slugAdjectives))]
	noun := slugNouns[randIndex(len(slugNouns))]
	suffix := make([]byte, 4)
	for i := range suffix {
		suffix[i] = slugSuffixAlphabet[randIndex(len(slugSuffixAlphabet))]
	}
	return adj + "-" + noun + "-" + string(suffix)
}

func randIndex(n int) int {
	var buf [8]byte
	if _, err := rand.Read(buf[:]); err != nil {
		panic(fmt.Sprintf("crypto/rand failed: %v", err))
	}
	return int(binary.BigEndian.Uint64(buf[:]) % uint64(n))
}
