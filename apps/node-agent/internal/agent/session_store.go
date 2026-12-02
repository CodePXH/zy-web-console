package agent

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// localSessionStore is the node-side source of truth for session task events.
// The cloud only needs the session identifier and can request deltas later.
type localSessionStore struct {
	root string
	mu   sync.Mutex
}

type localSessionEvent struct {
	EventID   string `json:"event_id"`
	Sequence  int64  `json:"sequence"`
	Type      string `json:"type"`
	Role      string `json:"role,omitempty"`
	Content   string `json:"content,omitempty"`
	TaskID    string `json:"task_id,omitempty"`
	Command   string `json:"command,omitempty"`
	Status    string `json:"status,omitempty"`
	Output    string `json:"output,omitempty"`
	Error     string `json:"error,omitempty"`
	CreatedAt int64  `json:"created_at"`
}

func (s *localSessionStore) read(sessionID string, cursor, limit int) ([]localSessionEvent, int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if cursor < 0 { cursor = 0 }
	if limit <= 0 || limit > 500 { limit = 500 }
	path := filepath.Join(s.root, safeSessionID(sessionID), "events.jsonl")
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) { return []localSessionEvent{}, cursor, nil }
	if err != nil { return nil, cursor, err }
	lines := strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
	if len(lines) == 1 && lines[0] == "" { return []localSessionEvent{}, cursor, nil }
	if cursor > len(lines) { cursor = len(lines) }
	end := cursor + limit
	if end > len(lines) { end = len(lines) }
	result := make([]localSessionEvent, 0, end-cursor)
	for _, line := range lines[cursor:end] {
		var event localSessionEvent
		if json.Unmarshal([]byte(line), &event) == nil { result = append(result, event) }
	}
	return result, end, nil
}

func (s *localSessionStore) summary(sessionID string, maxEvents int) (string, int, error) {
	events, cursor, err := s.read(sessionID, 0, 5000)
	if err != nil { return "", cursor, err }
	if maxEvents <= 0 || maxEvents > 40 { maxEvents = 40 }
	if len(events) > maxEvents { events = events[len(events)-maxEvents:] }
	lines := make([]string, 0, len(events))
	for _, event := range events {
		switch event.Type {
		case "message":
			lines = append(lines, fmt.Sprintf("%s: %s", event.Role, strings.TrimSpace(event.Content)))
		case "task_requested":
			lines = append(lines, fmt.Sprintf("task requested: %s", event.Command))
		case "task_result":
			output := strings.TrimSpace(event.Output)
			if len(output) > 500 { output = output[:500] + "…" }
			lines = append(lines, fmt.Sprintf("task %s: %s %s", event.Status, event.Command, output))
		}
	}
	return strings.Join(lines, "\n"), cursor, nil
}

func newLocalSessionStore() (*localSessionStore, error) {
	dir, err := configDir()
	if err != nil {
		return nil, err
	}
	root := filepath.Join(dir, "sessions")
	if err := os.MkdirAll(root, 0700); err != nil {
		return nil, fmt.Errorf("session store: %w", err)
	}
	return &localSessionStore{root: root}, nil
}

func safeSessionID(id string) string {
	id = strings.TrimSpace(id)
	if id == "" {
		return "unbound"
	}
	var b strings.Builder
	for _, r := range id {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "unbound"
	}
	return b.String()
}

func (s *localSessionStore) append(sessionID string, event localSessionEvent) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	dir := filepath.Join(s.root, safeSessionID(sessionID))
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	event.CreatedAt = time.Now().UTC().UnixMilli()
	event.EventID = fmt.Sprintf("%d-%s", event.CreatedAt, event.TaskID)
	path := filepath.Join(dir, "events.jsonl")
	data, err := json.Marshal(event)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.Write(append(data, '\n'))
	return err
}
