package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"os/user"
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
	if err := writeConfig(Config{ProtocolVersion: result.ProtocolVersion, ServerURL: serverURL.String(), NodeID: result.NodeID, NodeToken: result.NodeToken, Name: meta.Name, EnrolledAt: time.Now().UTC().Format(time.RFC3339)}); err != nil {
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
	// os.Interrupt is available on every supported target. Service wrappers can
	// cancel their process and let the reconnect loop end with the process.
	ctx, stop := signal.NotifyContext(parent, os.Interrupt)
	defer stop()
	retry := time.Second
	reconnectAttempts := 0
	for ctx.Err() == nil {
		err = connectOnce(ctx, *config, stdout, stderr, reconnectAttempts)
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

func connectOnce(ctx context.Context, config Config, stdout, stderr io.Writer, reconnectAttempts int) error {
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
	return heartbeatLoop(ctx, connection, meta, interval)
}

type incoming struct {
	Type                string          `json:"type"`
	Error               string          `json:"error"`
	HeartbeatIntervalMS int             `json:"heartbeatIntervalMs"`
	TaskID              string          `json:"taskId"`
	Data                json.RawMessage `json:"data"`
}

type commandRequest struct {
	TaskID    string `json:"taskId"`
	Command   string `json:"command"`
	TimeoutMS int    `json:"timeoutMs"`
}
type commandResult struct {
	Type   string `json:"type"`
	TaskID string `json:"taskId"`
	Status string `json:"status"`
	Output string `json:"output,omitempty"`
	Error  string `json:"error,omitempty"`
}

type taskManager struct {
	mu      sync.Mutex
	cancels map[string]context.CancelFunc
}

func newTaskManager() *taskManager { return &taskManager{cancels: make(map[string]context.CancelFunc)} }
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

func heartbeatLoop(ctx context.Context, connection *websocket.Conn, meta metadata, interval time.Duration) error {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	readFailure := make(chan error, 1)
	tasks := newTaskManager()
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
