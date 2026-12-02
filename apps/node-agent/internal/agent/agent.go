package agent

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const defaultHeartbeatInterval = 30 * time.Second

func osHostname() (string, error) { return os.Hostname() }

// Run is the CLI entry point. P1.1 reports capabilities and connection diagnostics;
// it still does not execute remote commands or access files.
func Run(parent context.Context, arguments []string, stdout, stderr io.Writer) error {
	command := "help"
	if len(arguments) > 0 {
		command = arguments[0]
	}
	switch command {
	case "enroll":
		return enroll(parent, arguments[1:], stdout)
	case "run":
		return run(parent, stdout, stderr)
	case "status":
		return showStatus(stdout, false)
	case "diagnose":
		return showStatus(stdout, true)
	case "help", "--help", "-h":
		printHelp(stdout)
		return nil
	default:
		printHelp(stderr)
		return fmt.Errorf("unknown command %q", command)
	}
}

func enroll(ctx context.Context, arguments []string, stdout io.Writer) error {
	flags := flag.NewFlagSet("enroll", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	server := flags.String("server", "", "Zylos server URL")
	code := flags.String("code", "", "one-time enrollment code")
	name := flags.String("name", "", "node name")
	root := flags.String("root", "", "sandbox root directory for P1.3 file operations")
	if err := flags.Parse(arguments); err != nil {
		return errors.New("usage: zylos-node enroll --server <URL> --code <one-time-code> [--name <name>]")
	}
	if strings.TrimSpace(*server) == "" || strings.TrimSpace(*code) == "" {
		return errors.New("usage: zylos-node enroll --server <URL> --code <one-time-code> [--name <name>]")
	}
	serverURL, err := normalizeServerURL(*server)
	if err != nil {
		return err
	}
	meta := nodeMetadata(*name)
	if strings.TrimSpace(*root) == "" {
		*root, err = defaultRoot()
		if err != nil {
			return err
		}
	}
	*root, err = filepath.Abs(*root)
	if err != nil {
		return fmt.Errorf("sandbox root: %w", err)
	}
	if err := os.MkdirAll(*root, 0700); err != nil {
		return fmt.Errorf("sandbox root: %w", err)
	}
	body, err := json.Marshal(struct {
		Code string `json:"code"`
		metadata
	}{Code: *code, metadata: meta})
	if err != nil {
		return err
	}
	endpoint, err := endpointURL(serverURL.String(), "/api/node-control/enroll")
	if err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := (&http.Client{Timeout: 20 * time.Second}).Do(request)
	if err != nil {
		return fmt.Errorf("enrollment request: %w", err)
	}
	defer response.Body.Close()
	var result struct {
		NodeID          string `json:"node_id"`
		NodeToken       string `json:"node_token"`
		ProtocolVersion int    `json:"protocol_version"`
		Error           string `json:"error"`
	}
	_ = json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&result)
	if response.StatusCode < 200 || response.StatusCode > 299 {
		if result.Error != "" {
			return errors.New(result.Error)
		}
		return fmt.Errorf("enrollment failed (%s)", response.Status)
	}
	if result.NodeID == "" || result.NodeToken == "" {
		return errors.New("enrollment response omitted node credentials")
	}
	if err := writeConfig(Config{ProtocolVersion: result.ProtocolVersion, ServerURL: serverURL.String(), NodeID: result.NodeID, NodeToken: result.NodeToken, Name: meta.Name, Root: *root, EnrolledAt: time.Now().UTC().Format(time.RFC3339)}); err != nil {
		return fmt.Errorf("save configuration: %w", err)
	}
	fmt.Fprintf(stdout, "Enrolled node %s. Run `zylos-node run` to connect.\n", result.NodeID)
	return nil
}

func run(parent context.Context, stdout, stderr io.Writer) error {
	config, err := readConfig()
	if err != nil {
		return err
	}
	if !validConfig(config) {
		return errors.New("this device is not enrolled; run `zylos-node enroll` first")
	}
	if strings.TrimSpace(config.Root) == "" {
		config.Root, err = defaultRoot()
		if err != nil {
			return err
		}
	}
	config.Root, err = filepath.Abs(config.Root)
	if err != nil {
		return fmt.Errorf("sandbox root: %w", err)
	}
	if err := os.MkdirAll(config.Root, 0700); err != nil {
		return fmt.Errorf("sandbox root: %w", err)
	}
	localSessions, err := newLocalSessionStore()
	if err != nil {
		return err
	}
	// os.Interrupt is available on every supported target. Service wrappers can
	// cancel their process and let the reconnect loop end with the process.
	ctx, stop := signal.NotifyContext(parent, os.Interrupt)
	defer stop()
	retry := time.Second
	reconnectAttempts := 0
	for ctx.Err() == nil {
		err = connectOnce(ctx, *config, stdout, stderr, reconnectAttempts, localSessions)
		if ctx.Err() != nil {
			break
		}
		if err != nil {
			reconnectAttempts++
			fmt.Fprintf(stderr, "Disconnected: %v; reconnecting in %s\n", err, retry)
		}
		select {
		case <-ctx.Done():
			break
		case <-time.After(retry):
		}
		if retry < 30*time.Second {
			retry *= 2
			if retry > 30*time.Second {
				retry = 30 * time.Second
			}
		}
	}
	return nil
}

func connectOnce(ctx context.Context, config Config, stdout, stderr io.Writer, reconnectAttempts int, localSessions *localSessionStore) error {
	endpoint, err := socketURL(config.ServerURL)
	if err != nil {
		return err
	}
	connection, _, err := websocket.DefaultDialer.DialContext(ctx, endpoint, nil)
	if err != nil {
		return err
	}
	defer connection.Close()
	meta := nodeMetadata(config.Name)
	meta.SandboxRoot = config.Root
	meta.ConnectionState = "connected"
	meta.ReconnectAttempts = reconnectAttempts
	if err := connection.WriteJSON(struct {
		Type            string   `json:"type"`
		ProtocolVersion int      `json:"protocolVersion"`
		NodeID          string   `json:"nodeId"`
		Token           string   `json:"token"`
		Data            metadata `json:"data"`
	}{Type: "node.hello", ProtocolVersion: protocolVersion, NodeID: config.NodeID, Token: config.NodeToken, Data: meta}); err != nil {
		return err
	}
	interval, err := waitForReady(connection)
	if err != nil {
		return err
	}
	fmt.Fprintf(stdout, "Connected to Zylos Node Control as %s\n", config.NodeID)
	return heartbeatLoop(ctx, connection, meta, interval, localSessions)
}

type incoming struct {
	Type                string          `json:"type"`
	Error               string          `json:"error"`
	HeartbeatIntervalMS int             `json:"heartbeatIntervalMs"`
	TaskID              string          `json:"taskId"`
	Data                json.RawMessage `json:"data"`
}

type commandRequest struct {
	TaskID          string `json:"taskId"`
	SessionID       string `json:"sessionId,omitempty"`
	Command         string `json:"command"`
	TimeoutMS       int    `json:"timeoutMs"`
}
type commandResult struct {
	Type   string `json:"type"`
	TaskID string `json:"taskId"`
	Status string `json:"status"`
	Output string `json:"output,omitempty"`
	Error  string `json:"error,omitempty"`
}
type fileRequest struct {
	TaskID    string `json:"taskId"`
	Operation string `json:"operation"`
	Path      string `json:"path"`
	Content   string `json:"content,omitempty"`
}
type fileResult struct {
	Type   string `json:"type"`
	TaskID string `json:"taskId"`
	Status string `json:"status"`
	Data   any    `json:"data,omitempty"`
	Error  string `json:"error,omitempty"`
}
type sessionHistoryRequest struct {
	RequestID string `json:"requestId"`
	SessionID string `json:"sessionId"`
	Cursor    int    `json:"cursor"`
	Limit     int    `json:"limit"`
}
type sessionHistoryResult struct {
	Type      string              `json:"type"`
	RequestID string              `json:"requestId"`
	SessionID string              `json:"sessionId"`
	Cursor    int                 `json:"cursor"`
	Events    []localSessionEvent `json:"events"`
	Summary   string              `json:"summary,omitempty"`
	Error     string              `json:"error,omitempty"`
}

type taskManager struct {
	mu      sync.Mutex
	cancels map[string]context.CancelFunc
	store   *localSessionStore
}

func newTaskManager(store *localSessionStore) *taskManager { return &taskManager{cancels: make(map[string]context.CancelFunc), store: store} }
func (m *taskManager) cancel(taskID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if cancel := m.cancels[taskID]; cancel != nil {
		cancel()
	}
}
func (m *taskManager) run(parent context.Context, connection *websocket.Conn, message incoming) {
	var request commandRequest
	if err := json.Unmarshal(message.Data, &request); err != nil {
		request.TaskID, request.Command = message.TaskID, ""
	}
	if request.TaskID == "" {
		request.TaskID = message.TaskID
	}
	if request.TimeoutMS <= 0 || request.TimeoutMS > 30_000 {
		request.TimeoutMS = 30_000
	}
	if m.store != nil {
		_ = m.store.append(request.SessionID, localSessionEvent{Type: "task_requested", TaskID: request.TaskID, Command: request.Command, Status: "running"})
	}
	ctx, cancel := context.WithTimeout(parent, time.Duration(request.TimeoutMS)*time.Millisecond)
	m.mu.Lock()
	m.cancels[request.TaskID] = cancel
	m.mu.Unlock()
	output, err := runBuiltinCommand(ctx, request.Command)
	cancel()
	m.mu.Lock()
	delete(m.cancels, request.TaskID)
	m.mu.Unlock()
	result := commandResult{Type: "node.command_result", TaskID: request.TaskID, Status: "completed", Output: output}
	if err != nil {
		result.Status = "failed"
		result.Error = err.Error()
	}
	if len(result.Output) > 32*1024 {
		result.Output = result.Output[:32*1024]
		result.Status = "failed"
		result.Error = "command output exceeded 32 KiB"
	}
	if m.store != nil {
		_ = m.store.append(request.SessionID, localSessionEvent{Type: "task_result", TaskID: request.TaskID, Command: request.Command, Status: result.Status, Output: result.Output, Error: result.Error})
	}
	_ = connection.WriteJSON(result)
}

func sandboxPath(root, requested string) (string, error) {
	if requested == "" {
		requested = "."
	}
	if filepath.IsAbs(requested) {
		return "", errors.New("absolute paths are not allowed")
	}
	clean := filepath.Clean(requested)
	if clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
		return "", errors.New("path escapes sandbox")
	}
	root, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	return filepath.Join(root, clean), nil
}
func (m *taskManager) runFile(parent context.Context, connection *websocket.Conn, message incoming, root string) {
	var request fileRequest
	if err := json.Unmarshal(message.Data, &request); err != nil {
		request.TaskID = message.TaskID
	}
	if request.TaskID == "" {
		request.TaskID = message.TaskID
	}
	ctx, cancel := context.WithTimeout(parent, 30*time.Second)
	defer cancel()
	result := fileResult{Type: "node.file_result", TaskID: request.TaskID, Status: "completed"}
	select {
	case <-ctx.Done():
		result.Status, result.Error = "failed", ctx.Err().Error()
	default:
		path, err := sandboxPath(root, request.Path)
		if err == nil {
			switch request.Operation {
			case "list":
				entries, readErr := os.ReadDir(path)
				if readErr != nil {
					err = readErr
				} else {
					items := make([]map[string]any, 0, len(entries))
					for i, entry := range entries {
						if i >= 200 {
							break
						}
						info, infoErr := entry.Info()
						if infoErr != nil {
							continue
						}
						items = append(items, map[string]any{"name": entry.Name(), "directory": entry.IsDir(), "size": info.Size()})
					}
					result.Data = items
				}
			case "read":
				info, statErr := os.Stat(path)
				if statErr != nil {
					err = statErr
				} else if info.IsDir() {
					err = errors.New("cannot read a directory")
				} else if info.Size() > 1<<20 {
					err = errors.New("file exceeds 1 MiB limit")
				} else {
					content, readErr := os.ReadFile(path)
					if readErr != nil {
						err = readErr
					} else {
						result.Data = map[string]any{"path": request.Path, "content": base64.StdEncoding.EncodeToString(content)}
					}
				}
			case "write":
				content, decodeErr := base64.StdEncoding.DecodeString(request.Content)
				if decodeErr != nil {
					err = errors.New("content must be base64")
				} else if len(content) > 1<<20 {
					err = errors.New("file exceeds 1 MiB limit")
				} else if parentDir := filepath.Dir(path); parentDir != root {
					if _, statErr := os.Stat(parentDir); statErr != nil {
						err = statErr
					}
				}
				if err == nil {
					err = os.WriteFile(path, content, 0600)
				}
				if err == nil {
					result.Data = map[string]any{"path": request.Path, "bytes": len(content)}
				}
			default:
				err = fmt.Errorf("file operation %q is not allowed", request.Operation)
			}
		}
		if err != nil {
			result.Status, result.Error = "failed", err.Error()
		}
	}
	_ = connection.WriteJSON(result)
}

func runBuiltinCommand(ctx context.Context, command string) (string, error) {
	select {
	case <-ctx.Done():
		return "", ctx.Err()
	default:
	}
	switch command {
	case "system_info":
		host, _ := osHostname()
		return fmt.Sprintf("hostname=%s\nos=%s\narch=%s\nagent=%s\n", host, runtime.GOOS, runtime.GOARCH, agentVersion), nil
	case "working_directory":
		value, err := os.Getwd()
		return value + "\n", err
	case "whoami":
		value, err := user.Current()
		if err != nil {
			return "", err
		}
		return value.Username + "\n", nil
	default:
		return "", fmt.Errorf("command %q is not allowed", command)
	}
}

// The server records the hello as a heartbeat, so it may send an acknowledgement
// before node.ready. It is an informational event, not a second authentication.
func waitForReady(connection *websocket.Conn) (time.Duration, error) {
	for {
		var message incoming
		if err := connection.ReadJSON(&message); err != nil {
			return 0, err
		}
		switch message.Type {
		case "node.heartbeat_ack":
			continue
		case "node.error":
			return 0, errors.New(message.Error)
		case "node.ready":
			interval := time.Duration(message.HeartbeatIntervalMS) * time.Millisecond
			if interval < 10*time.Second {
				interval = defaultHeartbeatInterval
			}
			return interval, nil
		default:
			return 0, fmt.Errorf("unexpected server message %q", message.Type)
		}
	}
}

func heartbeatLoop(ctx context.Context, connection *websocket.Conn, meta metadata, interval time.Duration, localSessions *localSessionStore) error {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	readFailure := make(chan error, 1)
	tasks := newTaskManager(localSessions)
	go func() {
		for {
			var message incoming
			if err := connection.ReadJSON(&message); err != nil {
				readFailure <- err
				return
			}
			if message.Type == "node.error" {
				readFailure <- errors.New(message.Error)
				return
			}
			if message.Type == "node.command" {
				go tasks.run(ctx, connection, message)
			}
			if message.Type == "node.command_cancel" {
				tasks.cancel(message.TaskID)
			}
			if message.Type == "node.file_request" {
				go tasks.runFile(ctx, connection, message, meta.SandboxRoot)
			}
			if message.Type == "node.session_history" || message.Type == "node.session_context" {
				go func() {
					var request sessionHistoryRequest
					result := sessionHistoryResult{Type: "node.session_history_result"}
					if err := json.Unmarshal(message.Data, &request); err != nil {
						result.Error = err.Error()
					} else {
						result.RequestID, result.SessionID, result.Cursor = request.RequestID, request.SessionID, request.Cursor
						result.Events, result.Cursor, err = localSessions.read(request.SessionID, request.Cursor, request.Limit)
						if message.Type == "node.session_context" {
							result.Summary, result.Cursor, err = localSessions.summary(request.SessionID, 40)
						}
						if err != nil { result.Error = err.Error() }
					}
					_ = connection.WriteJSON(result)
				}()
			}
			if message.Type == "node.session_message" {
				var event struct {
					SessionID string `json:"sessionId"`
					Role      string `json:"role"`
					Content   string `json:"content"`
				}
				if json.Unmarshal(message.Data, &event) == nil && localSessions != nil {
					_ = localSessions.append(event.SessionID, localSessionEvent{Type: "message", Role: event.Role, Content: event.Content})
				}
			}
		}
	}()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-readFailure:
			return err
		case <-ticker.C:
			if err := connection.WriteJSON(struct {
				Type string   `json:"type"`
				Data metadata `json:"data"`
			}{Type: "node.heartbeat", Data: meta}); err != nil {
				return err
			}
		}
	}
}

func showStatus(stdout io.Writer, diagnostics bool) error {
	config, err := readConfig()
	if err != nil {
		return err
	}
	path, err := configPath()
	if err != nil {
		return err
	}
	result := map[string]any{"enrolled": validConfig(config), "config_path": path}
	if validConfig(config) {
		result["node_id"], result["name"], result["server_url"], result["enrolled_at"], result["agent_version"] = config.NodeID, config.Name, config.ServerURL, config.EnrolledAt, agentVersion
	}
	if diagnostics {
		result["runtime"] = map[string]string{"goos": runtimeGOOS(), "goarch": runtimeGOARCH()}
	}
	return json.NewEncoder(stdout).Encode(result)
}

func runtimeGOOS() string   { return runtime.GOOS }
func runtimeGOARCH() string { return runtime.GOARCH }

func printHelp(writer io.Writer) {
	fmt.Fprintf(writer, "Zylos Node Agent %s\n\nCommands:\n  enroll --server <URL> --code <one-time-code> [--name <name>]\n  run\n  status\n  diagnose\n\nP1.1 reports capabilities and connection diagnostics. It cannot execute commands or access files.\n", agentVersion)
}
