package system

import (
	"context"
	"gorm.io/gorm"
	"sync"
)

// DeviceDepartmentMu serializes department edits/deletes and device assignment
// in the single server process.
var DeviceDepartmentMu sync.Mutex

// DeviceDepartmentIDs returns an active department and its active descendants.
// Missing, disabled, broken or cyclic branches never become an unscoped query.
func DeviceDepartmentIDs(ctx context.Context, db *gorm.DB, root int64) ([]int64, error) {
	var rows []AdminDept
	if err := db.WithContext(ctx).Select("id", "pid", "status").Find(&rows).Error; err != nil {
		return nil, err
	}
	byID := make(map[int64]AdminDept, len(rows))
	children := make(map[int64][]int64)
	for _, d := range rows {
		byID[d.ID] = d
		if d.Status == StatusEnabled {
			children[d.Pid] = append(children[d.Pid], d.ID)
		}
	}
	ancestors := map[int64]bool{}
	if root <= 0 {
		return nil, nil
	}
	for id := root; id != 0; {
		d, ok := byID[id]
		if !ok || d.Status != StatusEnabled || ancestors[id] {
			return nil, nil
		}
		ancestors[id] = true
		id = d.Pid
	}
	ids := []int64{root}
	seen := map[int64]bool{root: true}
	for i := 0; i < len(ids); i++ {
		for _, child := range children[ids[i]] {
			if !seen[child] {
				seen[child] = true
				ids = append(ids, child)
			}
		}
	}
	return ids, nil
}
