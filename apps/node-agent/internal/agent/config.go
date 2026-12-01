package agent

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// Config stores a device-specific credential. It must never be printed.
type Config struct {
	ProtocolVersion int    `json:"protocolVersion"`
	ServerURL       string `json:"serverUrl"`
	NodeID          string `json:"nodeId"`
	NodeToken       string `json:"nodeToken"`
	Name            string `json:"name"`
	Root            string `json:"root"`
	EnrolledAt      string `json:"enrolledAt"`
}

func configDir() (string, error) {
	if runtime.GOOS == "windows" {
		if appData := os.Getenv("APPDATA"); appData != "" {
			return filepath.Join(appData, "ZylosNode"), nil
		}
		return "", fmt.Errorf("APPDATA is not set")
	}
	if runtime.GOOS == "darwin" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(home, "Library", "Application Support", "ZylosNode"), nil
	}
	if base := os.Getenv("XDG_CONFIG_HOME"); base != "" {
		return filepath.Join(base, "zylos-node"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".config", "zylos-node"), nil
}

func configPath() (string, error) {
	dir, err := configDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "config.json"), nil
}

func defaultRoot() (string, error) {
	dir, err := configDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "workspace"), nil
}

func readConfig() (*Config, error) {
	path, err := configPath()
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var config Config
	if err := json.Unmarshal(data, &config); err != nil {
		return nil, fmt.Errorf("read configuration: %w", err)
	}
	return &config, nil
}

func writeConfig(config Config) error {
	dir, err := configDir()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(config, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	random := make([]byte, 8)
	if _, err := rand.Read(random); err != nil {
		return err
	}
	path, err := configPath()
	if err != nil {
		return err
	}
	temporary := filepath.Join(dir, fmt.Sprintf(".config-%x.tmp", random))
	if err := os.WriteFile(temporary, data, 0600); err != nil {
		return err
	}
	if err := os.Rename(temporary, path); err != nil {
		_ = os.Remove(temporary)
		return err
	}
	// Windows ACLs govern permissions. On POSIX, preserve owner-only access.
	if runtime.GOOS != "windows" {
		_ = os.Chmod(path, 0600)
	}
	return nil
}

func validConfig(config *Config) bool {
	return config != nil && strings.TrimSpace(config.ServerURL) != "" && strings.TrimSpace(config.NodeID) != "" && strings.TrimSpace(config.NodeToken) != ""
}
