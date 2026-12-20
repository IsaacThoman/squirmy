package dialog

import "testing"

func TestSanitizeDialogTitle(t *testing.T) {
	if got := sanitizeDialogTitle("Choose\x00 folder"); got != "Choose folder" {
		t.Errorf("sanitizeDialogTitle = %q, want %q", got, "Choose folder")
	}
}

func TestNormalizeChosenPath(t *testing.T) {
	tests := []struct {
		in   string
		want string
	}{
		{"", ""},
		{"   \r\n", ""},
		{"/Users/alice/Music/\n", "/Users/alice/Music"},
		{"/Users/alice/Music///", "/Users/alice/Music"},
		{"/", "/"},
		{"///", "/"},
		{"\ufeffC:\\Users\\Alice\\Music\r\n", "C:\\Users\\Alice\\Music"},
		{"C:\\", "C:\\"},
	}
	for _, tc := range tests {
		if got := normalizeChosenPath(tc.in); got != tc.want {
			t.Errorf("normalizeChosenPath(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}
