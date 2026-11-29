package agent

import (
	"fmt"
	"net/url"
	"path"
	"runtime"
	"strings"
)

const (
	agentVersion    = "0.1.0-p0-go"
	protocolVersion = 1
)

type metadata struct {
	Name         string `json:"name"`
	Platform     string `json:"platform"`
	Architecture string `json:"architecture"`
	AgentVersion string `json:"agent_version"`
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
	return metadata{Name: name, Platform: platform, Architecture: runtime.GOARCH, AgentVersion: agentVersion}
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
