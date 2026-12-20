package enrollment

import (
	"errors"
	"fmt"
	"slices"
	"strings"

	"auroraops/internal/module/ops"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const maxEnrollmentLocations = 16
const maxEnrollmentLocationDepth = 8

// EnrollmentLocationOption is deliberately narrower than an admin tree node.
// Never return addresses, remarks, or nodes outside the code's explicit scope.
type EnrollmentLocationOption struct {
	ID    uint64 `json:"id"`
	Label string `json:"label"`
}

func validateLocationScope(ids []uint64) error {
	if len(ids) > maxEnrollmentLocations {
		return fmt.Errorf("%w: at most %d locations can be allowed per code", ErrValidation, maxEnrollmentLocations)
	}
	seen := make(map[uint64]bool, len(ids))
	for _, id := range ids {
		if id == 0 || id > 1<<53-1 || seen[id] {
			return fmt.Errorf("%w: allowedLocationIds must contain unique positive IDs", ErrValidation)
		}
		seen[id] = true
	}
	return nil
}

// resolveLocation accepts only an enabled, non-deleted node reachable through
// enabled ancestors. Write transactions lock the inspected rows on databases
// that support row-level locks. A missing node, stale scope, disabled ancestor,
// or corrupt tree has the same externally visible result: unavailable.
func resolveLocation(tx *gorm.DB, id uint64, lock bool) (*EnrollmentLocationOption, error) {
	if id == 0 {
		return nil, nil
	}
	seen := make(map[uint64]bool)
	result := EnrollmentLocationOption{ID: id}
	for current := id; current != 0; {
		if seen[current] || len(seen) >= maxEnrollmentLocationDepth {
			return nil, nil
		}
		seen[current] = true
		var node ops.OpsLocation
		query := tx.Select("id", "pid", "name", "status").Where("id = ?", current)
		if lock {
			query = query.Clauses(clause.Locking{Strength: "UPDATE"})
		}
		if err := query.First(&node).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil, nil
			}
			return nil, err
		}
		if node.Status != ops.StatusEnabled || strings.TrimSpace(node.Name) == "" {
			return nil, nil
		}
		if current == id {
			result.Label = node.Name
		}
		current = node.Pid
	}
	return &result, nil
}

func selectedEnrollmentLocation(tx *gorm.DB, tok *EnrollmentToken, id uint64) (*EnrollmentLocationOption, error) {
	if id == 0 {
		return nil, nil
	}
	if slices.Contains(tok.AllowedLocationIDs, id) {
		location, err := resolveLocation(tx, id, true)
		if err != nil || location != nil {
			return location, err
		}
	}
	return nil, fmt.Errorf("%w: selected enrollment location is unavailable", ErrValidation)
}
