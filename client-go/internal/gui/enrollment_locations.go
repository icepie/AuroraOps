package gui

import (
	"fmt"
	"strings"

	"auroraops-client/internal/enrollclient"
)

// Keep the optional unbound choice first. Selection uses IDs, never the
// display label, and duplicated labels are disambiguated without a tree leak.
func enrollmentLocationChoices(locations []enrollclient.EnrollmentLocation) ([]string, []uint64) {
	labels, ids := []string{"不绑定位置"}, []uint64{0}
	seen, names := make(map[uint64]bool), make(map[string]int)
	for _, location := range locations {
		label := strings.TrimSpace(location.Label)
		if location.ID == 0 || location.ID > 1<<53-1 || seen[location.ID] || label == "" || len(ids) >= 17 {
			continue
		}
		seen[location.ID] = true
		names[label]++
		labels = append(labels, label)
		ids = append(ids, location.ID)
	}
	for i := 1; i < len(labels); i++ {
		if names[labels[i]] > 1 || labels[i] == labels[0] {
			labels[i] = fmt.Sprintf("%s（编号 %d）", labels[i], ids[i])
		}
	}
	return labels, ids
}
