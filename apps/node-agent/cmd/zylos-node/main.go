package main

import (
	"context"
	"fmt"
	"os"

	"github.com/CodePXH/zy-web-console/apps/node-agent/internal/agent"
)

func main() {
	if err := agent.Run(context.Background(), os.Args[1:], os.Stdout, os.Stderr); err != nil {
		fmt.Fprintf(os.Stderr, "zylos-node: %v\n", err)
		os.Exit(1)
	}
}
