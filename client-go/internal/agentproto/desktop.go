package agentproto

// DesktopSource describes a capturable display or window source.
type DesktopSource struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	Kind    string `json:"kind,omitempty"`
	Backend string `json:"backend,omitempty"`
	X       int    `json:"x,omitempty"`
	Y       int    `json:"y,omitempty"`
	Width   int    `json:"width,omitempty"`
	Height  int    `json:"height,omitempty"`
	Primary bool   `json:"primary,omitempty"`
}

// DesktopInputBackend describes an available input injection backend.
type DesktopInputBackend struct {
	ID        string   `json:"id"`
	Label     string   `json:"label"`
	Available bool     `json:"available"`
	Kinds     []string `json:"kinds,omitempty"`
	Requires  []string `json:"requires,omitempty"`
	Reason    string   `json:"reason,omitempty"`
}
