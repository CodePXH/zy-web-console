package agent

import "testing"

func TestEndpointURLPreservesReverseProxyPath(t *testing.T) {
	got, err := endpointURL("https://zylos.example/console/", "/api/node-control/enroll")
	if err != nil {
		t.Fatal(err)
	}
	if want := "https://zylos.example/console/api/node-control/enroll"; got != want {
		t.Fatalf("endpointURL() = %q, want %q", got, want)
	}
}

func TestSocketURLUsesSecureWebSocketAndReverseProxyPath(t *testing.T) {
	got, err := socketURL("https://zylos.example/console")
	if err != nil {
		t.Fatal(err)
	}
	if want := "wss://zylos.example/console/api/node-control/socket"; got != want {
		t.Fatalf("socketURL() = %q, want %q", got, want)
	}
}

func TestNormalizeServerURLRejectsUnsafeSchemes(t *testing.T) {
	if _, err := normalizeServerURL("file:///tmp/zylos"); err == nil {
		t.Fatal("expected unsafe scheme to be rejected")
	}
}

func TestNodeMetadataUsesProtocolPlatformNames(t *testing.T) {
	metadata := nodeMetadata("test-node")
	if metadata.Platform == "windows" {
		t.Fatal("protocol must use the existing Node.js platform name win32")
	}
}
