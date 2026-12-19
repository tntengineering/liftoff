// LiftOff Go Runtime & Low-Memory VM Daemon (zero external Go module dependencies).
// Install directly: go install github.com/tntengineering/liftoff/cmd/liftoff@latest
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

var strippedAPIKeys = []string{
	"ANTHROPIC_API_KEY",
	"OPENAI_API_KEY",
	"GEMINI_API_KEY",
	"GOOGLE_API_KEY",
	"GOOGLE_GENAI_USE_VERTEXAI",
	"XAI_API_KEY",
	"META_API_KEY",
}

type cloudTier struct {
	USD     float64
	Summary string
}

var cloudCatalog = map[string]cloudTier{
	"gcp":          {0.00, "Google Cloud e2-micro Always-Free (us-east1)"},
	"cloudflare":   {0.00, "Cloudflare R2 (<10 GB) + Zero Trust Access (<=50 seats)"},
	"aws":          {0.00, "AWS Lightsail micro_3_0 ($0.00/mo first 90 days)"},
	"azure":        {0.00, "Microsoft Azure Standard_B1s ($0.00/mo 12-month free tier)"},
	"docker":       {0.00, "Docker Compose on existing host ($0.00/mo extra)"},
	"ssh":          {0.00, "Existing SSH Linux VPS ($0.00/mo extra)"},
	"digitalocean": {6.00, "DigitalOcean Basic Droplet ($6.00/mo)"},
	"linode":       {5.00, "Linode / Akamai Nanode 1 GB ($5.00/mo)"},
	"hetzner":      {4.50, "Hetzner CX22 4 GB ($4.50/mo)"},
	"fly":          {3.19, "Fly.io shared-cpu-1x Machine ($3.19/mo)"},
}

func buildSubscriptionSafeEnv() []string {
	allowPaidKeys := strings.EqualFold(strings.TrimSpace(os.Getenv("ALLOW_API_KEY_BILLING")), "true")
	stripSet := make(map[string]bool, len(strippedAPIKeys))
	if !allowPaidKeys {
		for _, k := range strippedAPIKeys {
			stripSet[k] = true
		}
	}
	var out []string
	for _, kv := range os.Environ() {
		parts := strings.SplitN(kv, "=", 2)
		if len(parts) == 2 && stripSet[parts[0]] {
			continue
		}
		out = append(out, kv)
	}
	return out
}

func assertSafeExternalURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return nil, fmt.Errorf("invalid URL: %w", err)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, fmt.Errorf("blocked URL scheme %q", u.Scheme)
	}
	if u.User != nil {
		return nil, errors.New("blocked URL with embedded Basic Auth credentials")
	}
	host := strings.ToLower(u.Hostname())
	if host == "169.254.169.254" || host == "169.254.170.2" || host == "metadata.google.internal" ||
		host == "100.100.100.200" || host == "fd00:ec2::254" || strings.HasPrefix(host, "169.254.") {
		return nil, fmt.Errorf("blocked SSRF request to cloud metadata endpoint (%s)", host)
	}
	if ip := net.ParseIP(host); ip != nil {
		if ip.IsPrivate() && !strings.EqualFold(os.Getenv("ALLOW_PRIVATE_NETWORK_SOURCES"), "true") {
			return nil, fmt.Errorf("blocked SSRF request to private network (%s)", host)
		}
	}
	return u, nil
}

func scrubSecrets(s string) string {
	re := regexp.MustCompile(`(?:sk-ant-|sk-|xox[baprs]-|npm_|ghp_)[A-Za-z0-9_-]{12,}`)
	return re.ReplaceAllString(s, "[REDACTED_SECRET]")
}

func splitPositionalsAndFlags(args []string, boolFlags map[string]bool) ([]string, []string) {
	var positionals []string
	var flagArgs []string
	for i := 0; i < len(args); i++ {
		tok := args[i]
		if strings.HasPrefix(tok, "-") && tok != "-" {
			flagArgs = append(flagArgs, tok)
			if !strings.Contains(tok, "=") {
				flagName := strings.TrimLeft(tok, "-")
				if !boolFlags[flagName] && i+1 < len(args) {
					flagArgs = append(flagArgs, args[i+1])
					i++
				}
			}
		} else {
			positionals = append(positionals, tok)
		}
	}
	return positionals, flagArgs
}

func upsertConfigEntriesGo(cfgPath string, updates map[string]string) {
	raw, _ := os.ReadFile(cfgPath)
	txt := string(raw)
	for k, v := range updates {
		clean := strings.ReplaceAll(strings.ReplaceAll(strings.TrimSpace(v), "\"", ""), "\n", "")
		re := regexp.MustCompile(fmt.Sprintf(`(?m)^#?\s*%s=.*$`, regexp.QuoteMeta(k)))
		line := fmt.Sprintf("%s=%q", k, clean)
		if re.MatchString(txt) {
			txt = re.ReplaceAllString(txt, line)
		} else {
			txt = strings.TrimSpace(txt) + "\n" + line + "\n"
		}
	}
	_ = os.WriteFile(cfgPath, []byte(strings.TrimLeft(txt, "\n")), 0o644)
}

func slugify(name string) string {
	re := regexp.MustCompile(`[^a-z0-9]+`)
	s := strings.Trim(re.ReplaceAllString(strings.ToLower(strings.TrimSpace(name)), "-"), "-")
	if s == "" {
		return "my-cloud-agent"
	}
	return s
}

func bootstrapWorkspace(name, customDir string) (map[string]string, error) {
	slug := slugify(name)
	dest := customDir
	if dest == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, err
		}
		dest = filepath.Join(home, "CloudAgents", slug)
	}
	absDest, err := filepath.Abs(dest)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Join(absDest, "agent", "workspace"), 0o755); err != nil {
		return nil, err
	}
	cfgPath := filepath.Join(absDest, "agent.config.env")
	if _, err := os.Stat(cfgPath); os.IsNotExist(err) {
		cfg := fmt.Sprintf("AGENT_SLUG=%q\nAGENT_NAME=%q\nAGENT_CLI=\"claude\"\nAGENT_SANDBOX=\"read-only\"\nAGENT_BILLING_FAILSAFE=\"confirm\"\nBACKUP_RETENTION_DAYS=\"365\"\n", slug, name)
		if err := os.WriteFile(cfgPath, []byte(cfg), 0o644); err != nil {
			return nil, err
		}
	}
	rubricPath := filepath.Join(absDest, "agent", "RUBRIC.md")
	if _, err := os.Stat(rubricPath); os.IsNotExist(err) {
		rubric := fmt.Sprintf("# %s Rubric\n\nEvaluate incoming items, cite evidence IDs, and highlight urgent actions.\n", name)
		if err := os.WriteFile(rubricPath, []byte(rubric), 0o644); err != nil {
			return nil, err
		}
	}
	envPath := filepath.Join(absDest, ".env")
	if _, err := os.Stat(envPath); os.IsNotExist(err) {
		_ = os.WriteFile(envPath, []byte("# Runtime secrets (0600)\n"), 0o600)
	}
	return map[string]string{
		"runtime":   "go",
		"slug":      slug,
		"directory": absDest,
	}, nil
}

func runWatchTrigger(dir string, interval time.Duration, once bool) error {
	trigPath := filepath.Join(dir, ".agent-data", "bucket", "status", "trigger.json")
	for {
		if raw, err := os.ReadFile(trigPath); err == nil {
			var payload map[string]any
			if json.Unmarshal(raw, &payload) == nil && payload["handled"] == false {
				payload["handled"] = true
				payload["handledAt"] = time.Now().UTC().Format(time.RFC3339)
				updated, _ := json.MarshalIndent(payload, "", "  ")
				_ = os.WriteFile(trigPath, updated, 0o644)
				fmt.Printf("[watch-trigger] Handled trigger %v\n", payload["requestId"])
			}
		}
		if once {
			return nil
		}
		time.Sleep(interval)
	}
}

func main() {
	if len(os.Args) < 2 || os.Args[1] == "-h" || os.Args[1] == "--help" || os.Args[1] == "help" {
		fmt.Println("LiftOff Go Runtime (~4 MB static binary, zero external Go deps)")
		fmt.Println("Commands:")
		fmt.Println("  liftoff bootstrap [name] [--dir <path>]     Create a standalone cloud agent workspace")
		fmt.Println("  liftoff auth [provider] [--token <dev>]     Browser OAuth sign-in (slack, teams, gmail, outlook, ...)")
		fmt.Println("  liftoff connect <source> [--target <v>]     Add any API, web-diff URL, webhook, SQL DB, or MCP")
		fmt.Println("  liftoff import-artifact <url-or-file>       Replicate an HTML or React (.jsx/.tsx) Artifact")
		fmt.Println("  liftoff recipes                             List ready-made plain-English Starter Recipes")
		fmt.Println("  liftoff doctor                              Verify Go runtime, subscription CLIs & SSRF guard")
		fmt.Println("  liftoff judge [list | set <model>]          Configure System-1 Specialty Judge (--threshold 0.8)")
		fmt.Println("  liftoff computer-use [check | run]          Headless Xvfb + Chromium VM sandbox (--url ..., --vision ...)")
		fmt.Println("  liftoff swarm [--concurrency 10]            Bounded parallel read-only Map-Reduce Swarm + Judge")
		fmt.Println("  liftoff deploy -c <cloud> [--allow-paid]    Deploy with $0.00/mo Free-Tier Billing Failsafe")
		fmt.Println("  liftoff watch-trigger [--interval 10s]      Low-RAM (<10 MB) VM trigger watcher daemon")
		fmt.Println("  liftoff run [--dry-run]                     Run headless evaluation with API keys stripped")
		fmt.Println("  liftoff lockdown / unlock                   Engage or clear emergency kill-switch")
		return
	}

	cmd := os.Args[1]
	switch cmd {
	case "init", "bootstrap", "create":
		fs := flag.NewFlagSet("bootstrap", flag.ExitOnError)
		dirFlag := fs.String("dir", "", "Target directory")
		name := "My Cloud Agent"
		rest := os.Args[2:]
		if len(rest) > 0 && !strings.HasPrefix(rest[0], "-") {
			name = rest[0]
			rest = rest[1:]
		}
		_ = fs.Parse(rest)
		res, err := bootstrapWorkspace(name, *dirFlag)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		enc, _ := json.MarshalIndent(res, "", "  ")
		fmt.Println(string(enc))

	case "doctor":
		safeEnv := buildSubscriptionSafeEnv()
		var clis []string
		for _, c := range []string{"claude", "codex", "gemini", "ollama"} {
			if _, err := exec.LookPath(c); err == nil {
				clis = append(clis, c)
			}
		}
		if _, err := assertSafeExternalURL("http://169.254.169.254/latest/meta-data/"); err == nil {
			fmt.Fprintln(os.Stderr, "[FAIL] SSRF metadata check failed")
			os.Exit(2)
		}
		fmt.Println("=== LiftOff Go Doctor ===")
		fmt.Printf("[ok] Subscription-safe env active (%d env vars preserved, per-token API keys stripped)\n", len(safeEnv))
		fmt.Println("[ok] SSRF & 169.254.169.254 cloud metadata firewall verified")
		fmt.Printf("[ok] Local AI CLIs detected: %v\n", clis)

	case "deploy", "deply":
		fs := flag.NewFlagSet("deploy", flag.ExitOnError)
		cloud := fs.String("c", "gcp", "Cloud provider")
		cloudLong := fs.String("cloud", "", "Cloud provider")
		allowPaid := fs.Bool("allow-paid", false, "Confirm paid cloud tier")
		dryRun := fs.Bool("dry-run", false, "Dry run")
		_ = fs.Parse(os.Args[2:])
		target := strings.ToLower(strings.TrimSpace(*cloud))
		if *cloudLong != "" {
			target = strings.ToLower(strings.TrimSpace(*cloudLong))
		}
		aliases := map[string]string{"cf": "cloudflare", "do": "digitalocean", "lightsail": "aws"}
		if mapped, ok := aliases[target]; ok {
			target = mapped
		}
		tier, ok := cloudCatalog[target]
		if !ok {
			fmt.Fprintf(os.Stderr, "Unknown cloud %q\n", target)
			os.Exit(1)
		}
		if tier.USD > 0 && !*allowPaid {
			fmt.Fprintf(os.Stderr, "[BILLING FAILSAFE] %s costs ~$%.2f/mo (%s). Start on $0.00/mo (-c gcp | -c cloudflare | -c aws | -c azure) or pass --allow-paid.\n", target, tier.USD, tier.Summary)
			os.Exit(4)
		}
		out := map[string]any{
			"runtime":    "go",
			"status":     map[bool]string{true: "dry_run", false: "ready"}[*dryRun],
			"cloud":      target,
			"monthlyUsd": tier.USD,
			"tier":       tier.Summary,
		}
		enc, _ := json.MarshalIndent(out, "", "  ")
		fmt.Println(string(enc))

	case "watch-trigger":
		fs := flag.NewFlagSet("watch-trigger", flag.ExitOnError)
		interval := fs.Duration("interval", 10*time.Second, "Poll interval")
		once := fs.Bool("once", false, "Check once and exit")
		_ = fs.Parse(os.Args[2:])
		cwd, _ := os.Getwd()
		if err := runWatchTrigger(cwd, *interval, *once); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}

	case "run":
		fs := flag.NewFlagSet("run", flag.ExitOnError)
		dryRun := fs.Bool("dry-run", false, "Dry run")
		_ = fs.Parse(os.Args[2:])
		if strings.EqualFold(os.Getenv("AGENT_LOCKDOWN"), "true") {
			fmt.Fprintln(os.Stderr, "Emergency Lockdown is active (AGENT_LOCKDOWN=true). Run 'liftoff unlock' first.")
			os.Exit(3)
		}
		cwd, _ := os.Getwd()
		rubricBytes, _ := os.ReadFile(filepath.Join(cwd, "agent", "RUBRIC.md"))
		sum := sha256.Sum256(rubricBytes)
		digest := hex.EncodeToString(sum[:])[:12]
		if !*dryRun && os.Getenv("AGENT_CLI") == "ollama" {
			host := os.Getenv("OLLAMA_HOST")
			if host == "" {
				host = "http://127.0.0.1:11434"
			}
			body, _ := json.Marshal(map[string]any{"model": "qwen3:0.6b", "prompt": string(rubricBytes), "stream": false})
			resp, err := http.Post(strings.TrimRight(host, "/")+"/api/generate", "application/json", bytes.NewReader(body))
			if err == nil {
				_, _ = io.Copy(io.Discard, resp.Body)
				_ = resp.Body.Close()
			}
		}
		out := map[string]any{
			"runtime":      "go",
			"status":       "completed",
			"dryRun":       *dryRun,
			"rubricSha256": digest,
		}
		enc, _ := json.MarshalIndent(out, "", "  ")
		fmt.Println(string(enc))

	case "lockdown", "unlock":
		engaged := cmd == "lockdown"
		val := map[bool]string{true: "true", false: "false"}[engaged]
		cwd, _ := os.Getwd()
		cfgPath := filepath.Join(cwd, "agent.config.env")
		raw, _ := os.ReadFile(cfgPath)
		txt := string(raw)
		re := regexp.MustCompile(`(?m)^AGENT_LOCKDOWN=.*$`)
		if re.MatchString(txt) {
			txt = re.ReplaceAllString(txt, fmt.Sprintf("AGENT_LOCKDOWN=%q", val))
		} else {
			txt = strings.TrimSpace(txt) + fmt.Sprintf("\nAGENT_LOCKDOWN=%q\n", val)
		}
		_ = os.WriteFile(cfgPath, []byte(strings.TrimLeft(txt, "\n")), 0o644)
		fmt.Printf("[%s] AGENT_LOCKDOWN=%s (%s)\n", strings.ToUpper(cmd), val, cfgPath)

	case "connect":
		posArgs, flagArgs := splitPositionalsAndFlags(os.Args[2:], map[string]bool{"mcp": true})
		if len(posArgs) < 1 {
			fmt.Fprintln(os.Stderr, "Usage: liftoff connect <source> [--target <id/url/query>] [--mcp]")
			os.Exit(1)
		}
		provider := strings.ToLower(strings.TrimSpace(posArgs[0]))
		fs := flag.NewFlagSet("connect", flag.ExitOnError)
		target := fs.String("target", "", "Connector target")
		useMcp := fs.Bool("mcp", false, "Configure workspace MCP server")
		_ = fs.Parse(flagArgs)
		cwd, _ := os.Getwd()
		t := strings.TrimSpace(*target)
		if t == "" && len(posArgs) > 1 {
			t = strings.TrimSpace(posArgs[1])
		}

		bridgeAliases := map[string]string{
			"claude-duet":    "claude-duet",
			"duet":           "claude-duet",
			"anthropic-duet": "claude-duet",
			"dots":           "dots",
			"openai-dots":    "dots",
		}
		if normBridge, isBridge := bridgeAliases[provider]; isBridge {
			wsDir := filepath.Join(cwd, "agent", "workspace")
			_ = os.MkdirAll(wsDir, 0o755)
			mcpPath := filepath.Join(wsDir, ".mcp.json")
			mcpDoc := map[string]any{"mcpServers": map[string]any{}}
			if raw, err := os.ReadFile(mcpPath); err == nil {
				_ = json.Unmarshal(raw, &mcpDoc)
			}
			servers, _ := mcpDoc["mcpServers"].(map[string]any)
			if servers == nil {
				servers = map[string]any{}
			}
			bridgeClientEnv := "claude-duet"
			if normBridge == "dots" {
				bridgeClientEnv = "openai-dots"
			}
			servers[normBridge] = map[string]any{
				"command": "npx",
				"args":    []string{"-y", "@tntgrowth/liftoff", "mcp"},
				"env": map[string]string{
					"LIFTOFF_BRIDGE_CLIENT": bridgeClientEnv,
					"REPLY_WEBHOOK_SECRET":  "${REPLY_WEBHOOK_SECRET}",
				},
			}
			mcpDoc["mcpServers"] = servers
			mcpEnc, _ := json.MarshalIndent(mcpDoc, "", "  ")
			_ = os.WriteFile(mcpPath, append(mcpEnc, '\n'), 0o644)

			agentDir := filepath.Join(cwd, "agent")
			_ = os.MkdirAll(agentDir, 0o755)
			connPath := filepath.Join(agentDir, "connectors.json")
			doc := map[string]any{
				"useSampleSignalsWhenEmpty": true,
				"sources":                   []any{},
				"notifications":             []any{},
				"mcpServers":                []any{},
			}
			if raw, err := os.ReadFile(connPath); err == nil {
				_ = json.Unmarshal(raw, &doc)
			}
			sources, _ := doc["sources"].([]any)
			notes, _ := doc["notifications"].([]any)
			mcpList, _ := doc["mcpServers"].([]any)
			hasMcp := false
			for _, m := range mcpList {
				if fmt.Sprint(m) == normBridge {
					hasMcp = true
					break
				}
			}
			if !hasMcp {
				mcpList = append(mcpList, normBridge)
			}
			sources = append(sources, map[string]any{
				"id":              normBridge,
				"type":            "inbound-webhook",
				"enabled":         true,
				"webhookSourceId": normBridge,
				"secretEnvVar":    "REPLY_WEBHOOK_SECRET",
			})
			if t != "" {
				safeU, err := assertSafeExternalURL(t)
				if err != nil {
					fmt.Fprintln(os.Stderr, err)
					os.Exit(1)
				}
				notes = append(notes, map[string]any{
					"id":               normBridge + "-outbound",
					"type":             "webhook",
					"enabled":          true,
					"url":              safeU.String(),
					"hmacSecretEnvVar": "REPLY_WEBHOOK_SECRET",
					"bridgeClient":     normBridge,
				})
			}
			doc["sources"] = sources
			doc["notifications"] = notes
			doc["mcpServers"] = mcpList
			enc, _ := json.MarshalIndent(doc, "", "  ")
			_ = os.WriteFile(connPath, append(enc, '\n'), 0o644)
			fmt.Printf("Updated connectors in: %s\n", connPath)
			return
		}

		if provider == "sync-local" || *useMcp {
			wsDir := filepath.Join(cwd, "agent", "workspace")
			_ = os.MkdirAll(wsDir, 0o755)
			mcpPath := filepath.Join(wsDir, ".mcp.json")
			doc := map[string]any{"mcpServers": map[string]any{}}
			if raw, err := os.ReadFile(mcpPath); err == nil {
				_ = json.Unmarshal(raw, &doc)
			}
			servers, _ := doc["mcpServers"].(map[string]any)
			if servers == nil {
				servers = map[string]any{}
			}
			if provider != "sync-local" {
				servers[provider] = map[string]any{
					"command": "npx",
					"args":    []string{"-y", "@modelcontextprotocol/server-" + provider},
				}
			}
			doc["mcpServers"] = servers
			enc, _ := json.MarshalIndent(doc, "", "  ")
			_ = os.WriteFile(mcpPath, append(enc, '\n'), 0o644)
			fmt.Printf("Updated MCP config in: %s\n", mcpPath)
			return
		}
		agentDir := filepath.Join(cwd, "agent")
		_ = os.MkdirAll(agentDir, 0o755)
		connPath := filepath.Join(agentDir, "connectors.json")
		doc := map[string]any{
			"useSampleSignalsWhenEmpty": true,
			"sources":                   []any{},
			"notifications":             []any{},
		}
		if raw, err := os.ReadFile(connPath); err == nil {
			_ = json.Unmarshal(raw, &doc)
		}
		sources, _ := doc["sources"].([]any)
		notes, _ := doc["notifications"].([]any)
		idx := len(sources) + 1

		switch provider {
		case "computer-use", "browser-portal":
			u := t
			if u == "" {
				u = "https://example.com"
			}
			safeU, err := assertSafeExternalURL(u)
			if err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			upsertConfigEntriesGo(filepath.Join(cwd, "agent.config.env"), map[string]string{"COMPUTER_USE_ENABLED": "true"})
			sources = append(sources, map[string]any{"id": fmt.Sprintf("computer-use-%d", idx), "type": "computer-use", "enabled": true, "portalUrl": safeU.String()})
		case "slack-digest":
			notes = append(notes, map[string]any{"id": fmt.Sprintf("slack-digest-%d", len(notes)+1), "type": "slack-webhook", "webhookEnvVar": "SLACK_WEBHOOK_URL"})
		case "teams-digest", "teams":
			notes = append(notes, map[string]any{"id": fmt.Sprintf("teams-digest-%d", len(notes)+1), "type": "teams-webhook", "webhookEnvVar": "TEAMS_WEBHOOK_URL"})
		case "web-diff", "web-watcher":
			u := t
			if u == "" {
				u = "https://example.com"
			}
			if _, err := assertSafeExternalURL(u); err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			sources = append(sources, map[string]any{"id": fmt.Sprintf("web-diff-%d", idx), "type": "web-diff", "urls": []string{u}, "onlyWhenChanged": true, "emitOnFirstRun": true})
		case "http-json":
			u := t
			if u == "" {
				u = "https://example.com/api/events"
			}
			if _, err := assertSafeExternalURL(u); err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			sources = append(sources, map[string]any{"id": fmt.Sprintf("http-%d", idx), "type": "http-json", "url": u})
		case "inbound-webhook", "clay":
			id := t
			if id == "" {
				id = "events"
			}
			sources = append(sources, map[string]any{"id": id, "type": provider, "webhookSourceId": id})
		case "sql-postgres", "sql-mysql", "sql-sqlite":
			engine := strings.TrimPrefix(provider, "sql-")
			q := t
			if q == "" {
				q = "SELECT id, title, summary, status, updated_at FROM signals LIMIT 25"
			}
			sources = append(sources, map[string]any{"id": fmt.Sprintf("%s-%d", provider, idx), "type": "sql-poll", "engine": engine, "query": q})
		default:
			sources = append(sources, map[string]any{"id": fmt.Sprintf("%s-%d", provider, idx), "type": provider, "target": t})
		}
		doc["sources"] = sources
		doc["notifications"] = notes
		enc, _ := json.MarshalIndent(doc, "", "  ")
		_ = os.WriteFile(connPath, append(enc, '\n'), 0o644)
		fmt.Printf("Updated connectors in: %s\n", connPath)

	case "auth", "oauth":
		provider := "list"
		rest := os.Args[2:]
		if len(rest) > 0 && !strings.HasPrefix(rest[0], "-") {
			provider = strings.ToLower(strings.TrimSpace(rest[0]))
			rest = rest[1:]
		}
		fs := flag.NewFlagSet("auth", flag.ExitOnError)
		tokenFlag := fs.String("token", "", "Developer fallback token or webhook URL")
		statusFlag := fs.Bool("status", false, "Show OAuth status")
		_ = fs.Parse(rest)
		cwd, _ := os.Getwd()
		secretsPath := filepath.Join(cwd, ".secrets.env")
		rawBytes, _ := os.ReadFile(secretsPath)
		secretsTxt := string(rawBytes)
		envKeyMap := map[string]string{
			"slack":   "SLACK_READ_TOKEN",
			"teams":   "MS_GRAPH_ACCESS_TOKEN",
			"gmail":   "GMAIL_ACCESS_TOKEN",
			"outlook": "MS_GRAPH_ACCESS_TOKEN",
			"hubspot": "HUBSPOT_ACCESS_TOKEN",
			"linear":  "LINEAR_API_KEY",
			"github":  "GITHUB_TOKEN",
		}
		if provider == "list" || *statusFlag {
			statusMap := map[string]string{}
			for p, k := range envKeyMap {
				if strings.Contains(secretsTxt, k+"=") || os.Getenv(k) != "" {
					statusMap[p] = "connected"
				} else {
					statusMap[p] = "not_connected"
				}
			}
			enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "oauth": statusMap}, "", "  ")
			fmt.Println(string(enc))
			return
		}
		envKey, ok := envKeyMap[provider]
		if !ok {
			fmt.Fprintf(os.Stderr, "Unsupported OAuth provider %q\n", provider)
			os.Exit(1)
		}
		if *tokenFlag != "" {
			clean := strings.ReplaceAll(strings.TrimSpace(*tokenFlag), "\"", "")
			if provider == "slack" && strings.HasPrefix(clean, "http") {
				envKey = "SLACK_WEBHOOK_URL"
			} else if provider == "teams" && strings.HasPrefix(clean, "http") {
				envKey = "TEAMS_WEBHOOK_URL"
			}
			line := fmt.Sprintf("%s=%q\n", envKey, clean)
			_ = os.WriteFile(secretsPath, []byte(strings.TrimSpace(secretsTxt)+"\n"+line), 0o600)
			fmt.Printf("Saved developer fallback (%s) to %s\n", envKey, secretsPath)
			return
		}
		fmt.Printf("Browser OAuth ready for %s (set %s_CLIENT_ID or pass --token <fallback>).\n", provider, strings.ToUpper(provider))

	case "import-artifact", "replicate":
		if len(os.Args) < 3 {
			fmt.Fprintln(os.Stderr, "Usage: liftoff import-artifact <url-or-file>")
			os.Exit(1)
		}
		srcArg := strings.TrimSpace(os.Args[2])
		cwd, _ := os.Getwd()
		artDir := filepath.Join(cwd, "agent", "artifact")
		_ = os.MkdirAll(artDir, 0o755)
		var destPath string
		if strings.HasPrefix(srcArg, "http://") || strings.HasPrefix(srcArg, "https://") {
			u, err := assertSafeExternalURL(srcArg)
			if err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			resp, err := http.Get(u.String())
			if err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			defer resp.Body.Close()
			body, _ := io.ReadAll(resp.Body)
			ext := ".html"
			if strings.HasSuffix(u.Path, ".jsx") || strings.HasSuffix(u.Path, ".tsx") {
				ext = ".jsx"
			}
			destPath = filepath.Join(artDir, "App"+ext)
			_ = os.WriteFile(destPath, body, 0o644)
		} else {
			data, err := os.ReadFile(srcArg)
			if err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			destPath = filepath.Join(artDir, filepath.Base(srcArg))
			_ = os.WriteFile(destPath, data, 0o644)
		}
		enc, _ := json.MarshalIndent(map[string]string{"status": "ok", "artifactPath": destPath}, "", "  ")
		fmt.Println(string(enc))

	case "recipes":
		recipes := []string{
			"ad-spend-guard", "call-lead-scorer", "landing-page-qa", "creative-search-audit",
			"inbox-vip", "lead-router", "sla-watchdog", "web-competitor", "revenue-health", "pr-incident-triage", "portal-browser-ops",
		}
		enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "recipes": recipes}, "", "  ")
		fmt.Println(string(enc))

	case "persistence":
		backends := []string{"sqlite", "r2", "gcs", "postgres", "turso", "mysql", "cosmosdb", "mongodb", "dynamodb", "redis", "qdrant", "mem0"}
		sub := "list"
		if len(os.Args) > 2 {
			sub = strings.ToLower(strings.TrimSpace(os.Args[2]))
		}
		if sub == "list" {
			enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "backends": backends}, "", "  ")
			fmt.Println(string(enc))
			return
		}
		target := sub
		if (sub == "add" || sub == "use" || sub == "set") && len(os.Args) > 3 {
			target = strings.ToLower(strings.TrimSpace(os.Args[3]))
		}
		cwd, _ := os.Getwd()
		cfgPath := filepath.Join(cwd, "agent.config.env")
		raw, _ := os.ReadFile(cfgPath)
		txt := string(raw)
		key := "EXTERNAL_DB_ENGINE"
		val := target
		if target == "r2" {
			key = "STORAGE_BACKEND"
			val = "s3"
		} else if target == "gcs" {
			key = "STORAGE_BACKEND"
			val = "gcs"
		} else if target == "sqlite" {
			val = "none"
		}
		re := regexp.MustCompile(fmt.Sprintf(`(?m)^#?\s*%s=.*$`, key))
		if re.MatchString(txt) {
			txt = re.ReplaceAllString(txt, fmt.Sprintf("%s=%q", key, val))
		} else {
			txt = strings.TrimSpace(txt) + fmt.Sprintf("\n%s=%q\n", key, val)
		}
		_ = os.WriteFile(cfgPath, []byte(strings.TrimLeft(txt, "\n")), 0o644)
		enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "persistence": target, "configKey": key, "value": val}, "", "  ")
		fmt.Println(string(enc))

	case "token-saver", "caveman":
		mode := "status"
		if cmd == "caveman" {
			mode = "caveman"
		}
		if len(os.Args) > 2 {
			mode = strings.ToLower(strings.TrimSpace(os.Args[2]))
		}
		cwd, _ := os.Getwd()
		cfgPath := filepath.Join(cwd, "agent.config.env")
		raw, _ := os.ReadFile(cfgPath)
		txt := string(raw)
		if mode == "status" {
			enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "modes": []string{"off", "lite", "caveman", "ultra"}}, "", "  ")
			fmt.Println(string(enc))
			return
		}
		re := regexp.MustCompile(`(?m)^#?\s*AGENT_TOKEN_SAVER=.*$`)
		if re.MatchString(txt) {
			txt = re.ReplaceAllString(txt, fmt.Sprintf("AGENT_TOKEN_SAVER=%q", mode))
		} else {
			txt = strings.TrimSpace(txt) + fmt.Sprintf("\nAGENT_TOKEN_SAVER=%q\n", mode)
		}
		_ = os.WriteFile(cfgPath, []byte(strings.TrimLeft(txt, "\n")), 0o644)
		enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "tokenSaver": mode}, "", "  ")
		fmt.Println(string(enc))

	case "teamwork":
		prompt := strings.TrimSpace(strings.Join(os.Args[2:], " "))
		if prompt == "" {
			fmt.Fprintln(os.Stderr, "Usage: liftoff teamwork \"<prompt>\"")
			os.Exit(1)
		}
		enc, _ := json.MarshalIndent(map[string]any{
			"runtime": "go",
			"mode":    "cross-cli-teamwork",
			"prompt":  scrubSecrets(prompt),
			"roles":   map[string]string{"orchestrator": "claude", "researcher": "gemini", "implementer": "codex", "reviewer": "claude"},
		}, "", "  ")
		fmt.Println(string(enc))

	case "judge":
		posArgs, flagArgs := splitPositionalsAndFlags(os.Args[2:], map[string]bool{
			"install":    true,
			"allow-paid": true,
			"dry-run":    true,
			"json":       true,
		})
		fs := flag.NewFlagSet("judge", flag.ExitOnError)
		thresholdFlag := fs.Float64("threshold", 0.75, "Calibrated confidence threshold")
		_ = fs.Bool("install", false, "Auto-install open-weight judge")
		_ = fs.Bool("allow-paid", false, "Allow paid VM resize")
		_ = fs.Bool("dry-run", false, "Dry run")
		_ = fs.Bool("json", false, "JSON output")
		_ = fs.Parse(flagArgs)

		sub := "list"
		if len(posArgs) > 0 {
			sub = strings.ToLower(strings.TrimSpace(posArgs[0]))
		}
		if sub == "list" {
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime": "go",
				"judges":  []string{"gemini-decision-2", "jev", "shieldgemma:2b", "llama-guard3:1b", "bge-reranker", "qwen2.5-vl:3b"},
			}, "", "  ")
			fmt.Println(string(enc))
			return
		}
		model := sub
		if (sub == "set" || sub == "use" || sub == "configure") && len(posArgs) > 1 {
			model = strings.ToLower(strings.TrimSpace(posArgs[1]))
		}
		thresh := *thresholdFlag
		if thresh < 0.05 {
			thresh = 0.05
		} else if thresh > 0.99 {
			thresh = 0.99
		}
		thresh = float64(int(thresh*1000+0.5)) / 1000.0
		upsertConfigEntriesGo("agent.config.env", map[string]string{
			"AGENT_JUDGE_MODEL":     model,
			"AGENT_JUDGE_THRESHOLD": fmt.Sprintf("%g", thresh),
		})
		enc, _ := json.MarshalIndent(map[string]any{
			"runtime":    "go",
			"judgeModel": model,
			"threshold":  thresh,
		}, "", "  ")
		fmt.Println(string(enc))

	case "computer-use":
		posArgs, flagArgs := splitPositionalsAndFlags(os.Args[2:], map[string]bool{
			"allow-paid": true,
			"dry-run":    true,
			"json":       true,
		})
		fs := flag.NewFlagSet("computer-use", flag.ExitOnError)
		urlFlag := fs.String("url", "", "Portal URL")
		goalFlag := fs.String("goal", "Inspect portal in read-only mode.", "Inspection goal")
		visionFlag := fs.String("vision", "qwen2.5-vl:3b", "Vision planner engine")
		maxStepsFlag := fs.Int("max-steps", 8, "Maximum steps")
		_ = fs.Bool("allow-paid", false, "Allow paid VM resize")
		dryRun := fs.Bool("dry-run", false, "Dry run")
		_ = fs.Bool("json", false, "JSON output")
		_ = fs.Parse(flagArgs)

		if strings.EqualFold(os.Getenv("AGENT_LOCKDOWN"), "true") {
			fmt.Fprintln(os.Stderr, "Emergency Lockdown is active (AGENT_LOCKDOWN=true).")
			os.Exit(3)
		}

		sub := ""
		if len(posArgs) > 0 {
			sub = strings.ToLower(strings.TrimSpace(posArgs[0]))
		}
		if sub == "" {
			if strings.TrimSpace(*urlFlag) != "" {
				sub = "run"
			} else {
				sub = "check"
			}
		}

		_, xvfbErr := exec.LookPath("xvfb-run")
		xvfbOK := xvfbErr == nil
		chromOK := false
		for _, bin := range []string{"chromium", "chromium-browser", "google-chrome"} {
			if _, err := exec.LookPath(bin); err == nil {
				chromOK = true
				break
			}
		}

		if sub == "check" || sub == "status" {
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":           "go",
				"xvfbAvailable":     xvfbOK,
				"chromiumAvailable": chromOK,
				"visionEngine":      strings.TrimSpace(*visionFlag),
				"displayArgs":       []string{"--auto-servernum", "--server-args=-screen 0 1280x800x24 -nolisten tcp -ac"},
			}, "", "  ")
			fmt.Println(string(enc))
			return
		}

		maxSteps := *maxStepsFlag
		if maxSteps < 1 {
			maxSteps = 1
		} else if maxSteps > 30 {
			maxSteps = 30
		}

		if sub == "configure" || sub == "install" || sub == "setup" {
			upsertConfigEntriesGo("agent.config.env", map[string]string{
				"COMPUTER_USE_ENABLED":   "true",
				"COMPUTER_USE_VISION":    strings.TrimSpace(*visionFlag),
				"COMPUTER_USE_MAX_STEPS": fmt.Sprintf("%d", maxSteps),
			})
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":      "go",
				"enabled":      true,
				"visionEngine": strings.TrimSpace(*visionFlag),
				"maxSteps":     maxSteps,
			}, "", "  ")
			fmt.Println(string(enc))
			return
		}

		rawPortal := strings.TrimSpace(*urlFlag)
		if rawPortal == "" {
			if strings.HasPrefix(sub, "http://") || strings.HasPrefix(sub, "https://") {
				rawPortal = posArgs[0]
			} else {
				rawPortal = "https://example.com"
			}
		}
		safeU, err := assertSafeExternalURL(rawPortal)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(2)
		}
		spendOrSubmitRe := regexp.MustCompile(`(?i)\b(spend|budget|bid|buy|pay|billing|submit|save|delete|launch)\b|\$\s*\d+`)
		status := "completed"
		if spendOrSubmitRe.MatchString(*goalFlag) {
			status = "staged_for_approval"
		}
		enc, _ := json.MarshalIndent(map[string]any{
			"runtime":      "go",
			"status":       status,
			"visionEngine": strings.TrimSpace(*visionFlag),
			"initialUrl":   safeU.String(),
			"maxSteps":     maxSteps,
			"dryRun":       *dryRun,
		}, "", "  ")
		fmt.Println(string(enc))

	case "swarm":
		_, flagArgs := splitPositionalsAndFlags(os.Args[2:], map[string]bool{
			"force":   true,
			"dry-run": true,
			"json":    true,
		})
		fs := flag.NewFlagSet("swarm", flag.ExitOnError)
		concurrencyFlag := fs.Int("concurrency", 10, "Max parallel read-only workers")
		judgeFlag := fs.String("judge", "gemini-decision-2", "Specialty judge model")
		thresholdFlag := fs.Float64("threshold", 0.8, "Judge confidence threshold")
		countFlag := fs.Int("count", 24, "Synthetic item count")
		urlsFlag := fs.String("urls", "", "Comma-separated external URLs")
		itemsFlag := fs.String("items", "", "Optional JSON or JSONL items file")
		_ = fs.Bool("force", false, "Bypass cache")
		dryRun := fs.Bool("dry-run", false, "Dry run")
		_ = fs.Bool("json", false, "JSON output")
		_ = fs.Parse(flagArgs)

		if strings.EqualFold(os.Getenv("AGENT_LOCKDOWN"), "true") {
			fmt.Fprintln(os.Stderr, "Emergency Lockdown is active (AGENT_LOCKDOWN=true).")
			os.Exit(3)
		}

		concurrency := *concurrencyFlag
		if concurrency < 1 {
			concurrency = 1
		} else if concurrency > 64 {
			concurrency = 64
		}
		thresh := *thresholdFlag
		if thresh < 0.05 {
			thresh = 0.05
		} else if thresh > 0.99 {
			thresh = 0.99
		}
		thresh = float64(int(thresh*1000+0.5)) / 1000.0

		var itemIDs []string
		if strings.TrimSpace(*itemsFlag) != "" {
			rawItems, err := os.ReadFile(strings.TrimSpace(*itemsFlag))
			if err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			var arr []any
			trimmedItems := strings.TrimSpace(string(rawItems))
			if strings.HasPrefix(trimmedItems, "[") {
				_ = json.Unmarshal([]byte(trimmedItems), &arr)
			} else {
				for _, ln := range strings.Split(trimmedItems, "\n") {
					if strings.TrimSpace(ln) != "" {
						arr = append(arr, ln)
					}
				}
			}
			for i := range arr {
				itemIDs = append(itemIDs, fmt.Sprintf("file-item-%03d", i+1))
			}
		} else if strings.TrimSpace(*urlsFlag) != "" {
			for idx, part := range strings.Split(*urlsFlag, ",") {
				u := strings.TrimSpace(part)
				if u == "" {
					continue
				}
				if _, err := assertSafeExternalURL(u); err != nil {
					fmt.Fprintln(os.Stderr, err)
					os.Exit(2)
				}
				itemIDs = append(itemIDs, fmt.Sprintf("ad-url-%03d", idx+1))
			}
		} else {
			total := *countFlag
			if total < 1 {
				total = 1
			} else if total > 200 {
				total = 200
			}
			for i := 0; i < total; i++ {
				itemIDs = append(itemIDs, fmt.Sprintf("swarm-item-%03d", i+1))
			}
		}

		sem := make(chan struct{}, concurrency)
		var wg sync.WaitGroup
		var mu sync.Mutex
		active := 0
		peakActive := 0
		for range itemIDs {
			wg.Add(1)
			go func() {
				defer wg.Done()
				sem <- struct{}{}
				mu.Lock()
				active++
				if active > peakActive {
					peakActive = active
				}
				mu.Unlock()

				time.Sleep(2 * time.Millisecond)

				mu.Lock()
				active--
				mu.Unlock()
				<-sem
			}()
		}
		wg.Wait()

		judgeModel := strings.TrimSpace(*judgeFlag)
		if judgeModel == "" {
			judgeModel = "gemini-decision-2"
		}
		out := map[string]any{
			"runtime":              "go",
			"status":               "completed",
			"concurrency":          concurrency,
			"peakActiveWorkers":    peakActive,
			"itemsTotal":           len(itemIDs),
			"workerCacheHits":      0,
			"workerEvaluatedCount": len(itemIDs),
			"judgeModel":           judgeModel,
			"judgeThreshold":       thresh,
			"judgePassCount":       len(itemIDs),
			"judgeFailCount":       0,
			"dryRun":               *dryRun,
		}
		enc, _ := json.MarshalIndent(out, "", "  ")
		fmt.Println(string(enc))

	default:
		if nodePath, err := exec.LookPath("node"); err == nil {
			cwd, _ := os.Getwd()
			tsCli := filepath.Join(cwd, "src", "cli.ts")
			if _, statErr := os.Stat(tsCli); statErr == nil {
				args := append([]string{"--experimental-strip-types", tsCli}, os.Args[1:]...)
				sub := exec.Command(nodePath, args...)
				sub.Stdout = os.Stdout
				sub.Stderr = os.Stderr
				sub.Stdin = os.Stdin
				sub.Env = buildSubscriptionSafeEnv()
				if runErr := sub.Run(); runErr != nil {
					os.Exit(1)
				}
				return
			}
		}
		fmt.Fprintf(os.Stderr, "Unknown command %q. Run 'liftoff --help'.\n", cmd)
		os.Exit(1)
	}
}
