package agent

import (
	"fmt"
	"net/url"
	"path"
	"runtime"
	"strings"
)

const (
	agentVersion    = "0.1.6-p1.5-local-session"
	protocolVersion = 3
)

type metadata struct {
	Name              string   `json:"name"`
	Platform          string   `json:"platform"`
	Architecture      string   `json:"architecture"`
	AgentVersion      string   `json:"agent_version"`
	Capabilities      []string `json:"capabilities,omitempty"`
	ConnectionState   string   `json:"connection_state,omitempty"`
	ReconnectAttempts int      `json:"reconnect_attempts,omitempty"`
	SandboxRoot       string   `json:"sandbox_root,omitempty"`
}

func nodeMetadata(name string) metadata {
	name = strings.TrimSpace(name)
	if name == "" {
		name, _ = osHostname()
	}
	if len([]rune(name)) > 80 {
		name = string([]rune(name)[:80])
	}
	// The existing Node Control protocol uses Node.js platform names; preserve
	// that public contract while the agent implementation moves to Go.
	platform := runtime.GOOS
	if platform == "windows" {
		platform = "win32"
	}
	return metadata{Name: name, Platform: platform, Architecture: runtime.GOARCH, AgentVersion: agentVersion, Capabilities: []string{"heartbeat", "diagnostics", "task-state", "file-list", "file-read", "file-write"}}
}

func normalizeServerURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme == "" || u.Host == "" {
		return nil, fmt.Errorf("server URL must be an absolute http or https URL")
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, fmt.Errorf("server URL must use http or https")
	}
	u.RawQuery, u.Fragment = "", ""
	u.Path = strings.TrimSuffix(u.Path, "/")
	return u, nil
}

func endpointURL(serverURL, suffix string) (string, error) {
	u, err := normalizeServerURL(serverURL)
	if err != nil {
		return "", err
	}
	u.Path = path.Join(u.Path, suffix)
	if !strings.HasPrefix(u.Path, "/") {
		u.Path = "/" + u.Path
	}
	return u.String(), nil
}

func socketURL(serverURL string) (string, error) {
	u, err := normalizeServerURL(serverURL)
	if err != nil {
		return "", err
	}
	if u.Scheme == "https" {
		u.Scheme = "wss"
	} else {
		u.Scheme = "ws"
	}
	u.Path = path.Join(u.Path, "/api/node-control/socket")
	if !strings.HasPrefix(u.Path, "/") {
		u.Path = "/" + u.Path
	}
	return u.String(), nil
}
