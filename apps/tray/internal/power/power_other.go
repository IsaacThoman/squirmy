//go:build !darwin && !windows && !linux

package power

type SleepInhibitor struct {
	enabled bool
}

func NewSleepInhibitor() *SleepInhibitor { return &SleepInhibitor{} }
func (s *SleepInhibitor) Enabled() bool  { return s.enabled }
func (s *SleepInhibitor) SetEnabled(enabled bool) error {
	s.enabled = enabled
	return nil
}
func (s *SleepInhibitor) Close() {}
