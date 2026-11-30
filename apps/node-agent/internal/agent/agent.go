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
	"runtime"
	"strings"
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
	Type                string `json:"type"`
	Error               string `json:"error"`
	HeartbeatIntervalMS int    `json:"heartbeatIntervalMs"`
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
