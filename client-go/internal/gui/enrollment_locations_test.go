package gui

import (
	"slices"
	"testing"

	"auroraops-client/internal/enrollclient"
)

func TestEnrollmentLocationChoicesPreserveOptionalAuthoritativeIDs(t *testing.T) {
	labels, ids := enrollmentLocationChoices([]enrollclient.EnrollmentLocation{
		{ID: 0, Label: "Invalid"},
		{ID: 101, Label: " Lab "},
		{ID: 102, Label: "Lab"},
		{ID: 102, Label: "Duplicate ID"},
		{ID: 103, Label: " "},
	})
	if !slices.Equal(ids, []uint64{0, 101, 102}) ||
		!slices.Equal(labels, []string{"不绑定位置", "Lab（编号 101）", "Lab（编号 102）"}) {
		t.Fatalf("invalid enrollment choices: %q %v", labels, ids)
	}
	labels, ids = enrollmentLocationChoices(nil)
	if !slices.Equal(ids, []uint64{0}) || !slices.Equal(labels, []string{"不绑定位置"}) {
		t.Fatalf("old server schema must remain unbound: %q %v", labels, ids)
	}
}
