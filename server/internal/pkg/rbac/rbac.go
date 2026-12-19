package rbac

import (
	"fmt"
	"strings"

	"github.com/casbin/casbin/v3"
	"github.com/casbin/casbin/v3/model"
	gormadapter "github.com/casbin/gorm-adapter/v3"
	"gorm.io/gorm"
)

const defaultModelConf = `
[request_definition]
r = sub, obj, act

[policy_definition]
p = sub, obj, act

[role_definition]
g = _, _

[policy_effect]
e = some(where (p.eft == allow))

[matchers]
m = g(r.sub, p.sub) && keyMatch(r.obj, p.obj) && regexMatch(r.act, p.act)
`

type Enforcer struct {
	enforcer     *casbin.SyncedEnforcer
	superRoleKey string
}

// New initializes a Casbin SyncedEnforcer backed by GORM (admin_role_casbin table).
func New(gdb *gorm.DB, modelPath, tablePrefix, superRoleKey string) (*Enforcer, error) {
	adapter, err := gormadapter.NewAdapterByDBUseTableName(gdb, tablePrefix, "admin_role_casbin")
	if err != nil {
		return nil, fmt.Errorf("init casbin gorm adapter: %w", err)
	}

	var m model.Model
	if modelPath != "" {
		m, err = model.NewModelFromFile(modelPath)
	}
	if err != nil || m == nil {
		m, err = model.NewModelFromString(defaultModelConf)
		if err != nil {
			return nil, fmt.Errorf("load casbin model: %w", err)
		}
	}

	e, err := casbin.NewSyncedEnforcer(m, adapter)
	if err != nil {
		return nil, fmt.Errorf("create casbin enforcer: %w", err)
	}
	if err := e.LoadPolicy(); err != nil {
		return nil, fmt.Errorf("load casbin policy: %w", err)
	}
	if superRoleKey == "" {
		superRoleKey = "super"
	}
	return &Enforcer{enforcer: e, superRoleKey: superRoleKey}, nil
}

// Enforce checks whether roleKey can call (path, method).
func (e *Enforcer) Enforce(roleKey, path, method string) (bool, error) {
	if roleKey == e.superRoleKey {
		return true, nil
	}
	return e.enforcer.Enforce(roleKey, path, strings.ToUpper(method))
}

// ReplaceRolePolicies replaces all API policies for roleKey with the provided permissions.
// Each permission entry supports either "/path" (allows all methods ".*") or "METHOD:/path".
func (e *Enforcer) ReplaceRolePolicies(roleKey string, permissions []string) error {
	if _, err := e.enforcer.RemoveFilteredPolicy(0, roleKey); err != nil {
		return err
	}
	seen := make(map[string]struct{}, len(permissions))
	rules := make([][]string, 0, len(permissions))
	for _, raw := range permissions {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			continue
		}
		method := ".*"
		obj := raw
		if idx := strings.Index(raw, ":"); idx > 0 {
			candMethod := strings.ToUpper(strings.TrimSpace(raw[:idx]))
			switch candMethod {
			case "GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS", "HEAD", ".*":
				method = candMethod
				obj = strings.TrimSpace(raw[idx+1:])
			}
		}
		if IsGlobalPermission(obj) {
			continue
		}
		if !strings.HasPrefix(obj, "/") {
			obj = "/" + obj
		}
		key := method + "|" + obj
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		rules = append(rules, []string{roleKey, obj, method})
	}
	if len(rules) > 0 {
		if _, err := e.enforcer.AddPolicies(rules); err != nil {
			return err
		}
	}
	return e.enforcer.SavePolicy()
}

// SuperRoleKey returns the configured super admin role key.
func (e *Enforcer) SuperRoleKey() string {
	return e.superRoleKey
}

// IsGlobalPermission rejects unscoped menu wildcards, with or without a method.
// Scope-specific legacy patterns such as GET:/device/* retain their semantics.
func IsGlobalPermission(raw string) bool {
	path := strings.TrimSpace(raw)
	if idx := strings.Index(path, ":"); idx >= 0 {
		path = strings.TrimSpace(path[idx+1:])
	}
	return strings.HasPrefix(path, "*") || strings.HasPrefix(path, "/*")
}
