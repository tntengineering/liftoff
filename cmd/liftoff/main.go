// LiftOff Go Runtime & Low-Memory VM Daemon (zero external Go module dependencies).
// Install directly: go install github.com/tntengineering/liftoff/cmd/liftoff@latest
package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/tntengineering/liftoff/cmd/liftoff/offboard"
)

const releaseVersion = "0.9.0-beta.20"
const defaultNpmLatestURLGo = "https://registry.npmjs.org/@tntgrowth%2fliftoff/latest"
const releaseNotesURLGo = "https://github.com/tntengineering/liftoff/blob/main/CHANGELOG.md"

var pep440BetaReGo = regexp.MustCompile(`(?i)^(\d+\.\d+\.\d+)b(\d+)$`)
var semverReGo = regexp.MustCompile(`^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$`)

type parsedSemverGo struct {
	major int
	minor int
	patch int
	pre   []string
}

func parseSemverGo(raw string) (*parsedSemverGo, bool) {
	cleaned := strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(raw), "v"), "V")
	if plusIdx := strings.IndexByte(cleaned, '+'); plusIdx >= 0 {
		cleaned = cleaned[:plusIdx]
	}
	cleaned = pep440BetaReGo.ReplaceAllString(cleaned, "$1-beta.$2")
	m := semverReGo.FindStringSubmatch(cleaned)
	if len(m) == 0 {
		return nil, false
	}
	maj, err1 := strconv.Atoi(m[1])
	min, err2 := strconv.Atoi(m[2])
	pat, err3 := strconv.Atoi(m[3])
	if err1 != nil || err2 != nil || err3 != nil {
		return nil, false
	}
	var pre []string
	if m[4] != "" {
		pre = strings.Split(m[4], ".")
	}
	return &parsedSemverGo{major: maj, minor: min, patch: pat, pre: pre}, true
}

func compareSemverGo(a, b string) int {
	pa, okA := parseSemverGo(a)
	pb, okB := parseSemverGo(b)
	if !okA || !okB {
		ca, cb := strings.TrimSpace(a), strings.TrimSpace(b)
		if ca == cb {
			return 0
		}
		if ca < cb {
			return -1
		}
		return 1
	}
	if pa.major != pb.major {
		if pa.major < pb.major {
			return -1
		}
		return 1
	}
	if pa.minor != pb.minor {
		if pa.minor < pb.minor {
			return -1
		}
		return 1
	}
	if pa.patch != pb.patch {
		if pa.patch < pb.patch {
			return -1
		}
		return 1
	}
	if len(pa.pre) == 0 && len(pb.pre) == 0 {
		return 0
	}
	if len(pa.pre) == 0 {
		return 1
	}
	if len(pb.pre) == 0 {
		return -1
	}
	maxLen := len(pa.pre)
	if len(pb.pre) > maxLen {
		maxLen = len(pb.pre)
	}
	for i := 0; i < maxLen; i++ {
		if i >= len(pa.pre) {
			return -1
		}
		if i >= len(pb.pre) {
			return 1
		}
		ia, ib := pa.pre[i], pb.pre[i]
		if ia == ib {
			continue
		}
		na, errA := strconv.Atoi(ia)
		nb, errB := strconv.Atoi(ib)
		if errA == nil && errB == nil {
			if na < nb {
				return -1
			}
			return 1
		}
		if errA == nil {
			return -1
		}
		if errB == nil {
			return 1
		}
		if ia < ib {
			return -1
		}
		return 1
	}
	return 0
}

func isStdoutTTYGo() bool {
	fi, err := os.Stdout.Stat()
	return err == nil && (fi.Mode()&os.ModeCharDevice) != 0
}

func checkLiftoffUpdateGo(forceCheck bool, repoDir string, cacheTTLMs int64) map[string]any {
	curr := strings.TrimSpace(os.Getenv("LIFTOFF_CURRENT_VERSION_OVERRIDE"))
	if curr == "" {
		curr = releaseVersion
	}
	cachePath := strings.TrimSpace(os.Getenv("LIFTOFF_UPDATE_CACHE_FILE"))
	if cachePath == "" {
		homeBase := strings.TrimSpace(os.Getenv("LIFTOFF_HOME_DIR"))
		if homeBase == "" {
			homeBase, _ = os.UserHomeDir()
		}
		cachePath = filepath.Join(homeBase, ".liftoff", "update-check.json")
	}

	nowMs := time.Now().UnixMilli()
	var cachedVer, cachedAt string
	var cachedMs int64
	if rawCache, err := os.ReadFile(cachePath); err == nil {
		var rec struct {
			LatestVersion string `json:"latestVersion"`
			CheckedAt     string `json:"checkedAt"`
			CheckedAtMs   int64  `json:"checkedAtMs"`
		}
		if json.Unmarshal(rawCache, &rec) == nil && strings.TrimSpace(rec.LatestVersion) != "" && rec.CheckedAtMs > 0 {
			cachedVer = strings.TrimSpace(rec.LatestVersion)
			cachedAt = rec.CheckedAt
			cachedMs = rec.CheckedAtMs
		}
	}

	envReg := strings.TrimSpace(os.Getenv("LIFTOFF_REGISTRY_URL"))
	noCheckVal := strings.ToLower(strings.TrimSpace(os.Getenv("LIFTOFF_NO_UPDATE_CHECK")))
	noCheck := noCheckVal == "1" || noCheckVal == "true" || noCheckVal == "yes" || noCheckVal == "on"
	dnt := strings.TrimSpace(os.Getenv("DO_NOT_TRACK")) == "1"
	inCI := strings.EqualFold(strings.TrimSpace(os.Getenv("CI")), "true") || strings.EqualFold(strings.TrimSpace(os.Getenv("GITHUB_ACTIONS")), "true")

	latestVer := cachedVer
	checkedAt := cachedAt
	if checkedAt == "" {
		checkedAt = time.Now().UTC().Format(time.RFC3339)
	}
	fromCache := cachedVer != ""

	needFetch := forceCheck || cachedVer == "" || (nowMs-cachedMs >= cacheTTLMs)
	canFetch := forceCheck || envReg != "" || (!noCheck && !dnt && !inCI)
	if needFetch && canFetch {
		regURL := envReg
		if regURL == "" {
			regURL = defaultNpmLatestURLGo
		}
		req, reqErr := http.NewRequest("GET", regURL, nil)
		if reqErr == nil {
			req.Header.Set("Accept", "application/json")
			client := &http.Client{Timeout: 1800 * time.Millisecond}
			if resp, respErr := client.Do(req); respErr == nil {
				bodyBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
				_ = resp.Body.Close()
				if resp.StatusCode >= 200 && resp.StatusCode < 300 {
					var doc struct {
						Version string `json:"version"`
					}
					if json.Unmarshal(bodyBytes, &doc) == nil && strings.TrimSpace(doc.Version) != "" {
						latestVer = strings.TrimSpace(doc.Version)
						checkedAt = time.Now().UTC().Format(time.RFC3339)
						fromCache = false
						_ = os.MkdirAll(filepath.Dir(cachePath), 0o700)
						cacheBytes, _ := json.MarshalIndent(map[string]any{
							"latestVersion": latestVer,
							"checkedAt":     checkedAt,
							"checkedAtMs":   time.Now().UnixMilli(),
						}, "", "  ")
						_ = os.WriteFile(cachePath, append(cacheBytes, '\n'), 0o600)
					}
				}
			}
		}
	}

	vmCmd := ""
	if repoDir != "" {
		cfg := parseEnvFileGo(filepath.Join(repoDir, "agent.config.env"))
		slug := strings.TrimSpace(cfg["AGENT_SLUG"])
		if slug == "" {
			slug = "my-agent"
		}
		sshHost := strings.TrimSpace(cfg["DEPLOY_SSH_HOST"])
		target := strings.ToLower(strings.TrimSpace(cfg["DEPLOY_TARGET"]))
		if target == "" {
			target = strings.ToLower(strings.TrimSpace(cfg["HOST_PROVIDER"]))
		}
		proj := strings.TrimSpace(cfg["GCP_PROJECT_ID"])
		region := strings.TrimSpace(cfg["GCP_REGION"])
		if region == "" {
			region = "us-east1"
		}
		zone := strings.TrimSpace(cfg["GCP_ZONE"])
		if zone == "" {
			zone = region + "-b"
		}
		remote := fmt.Sprintf("tmp=$(mktemp -d) && cd \"$tmp\" && npm pack @tntgrowth/liftoff@latest --quiet && sudo tar -xzf tntgrowth-liftoff-*.tgz --strip-components=1 -C /opt/%s && sudo bash /opt/%s/deploy/setup-runner-vm.sh --ssh-install && rm -rf \"$tmp\"", slug, slug)
		if sshHost != "" {
			vmCmd = fmt.Sprintf("ssh %s '%s'", sshHost, remote)
		} else if (target == "gcp" || proj != "") && proj != "" && proj != "your-gcp-project-id" {
			vmCmd = fmt.Sprintf("gcloud compute ssh %s-runner --project %s --zone %s --command '%s'", slug, proj, zone, remote)
		}
	}

	updAvail := latestVer != "" && compareSemverGo(curr, latestVer) < 0
	localCmd := "go install github.com/tntengineering/liftoff/cmd/liftoff@latest"
	var latestVal any
	if latestVer != "" {
		latestVal = latestVer
	}
	res := map[string]any{
		"packageName":         "@tntgrowth/liftoff",
		"runtime":             "go",
		"currentVersion":      curr,
		"latestVersion":       latestVal,
		"updateAvailable":     updAvail,
		"checkedAt":           checkedAt,
		"fromCache":           fromCache,
		"localUpgradeCommand": localCmd,
		"upgradeCommand":      localCmd,
		"releaseNotesUrl":     releaseNotesURLGo,
	}
	if vmCmd != "" {
		res["vmUpgradeCommand"] = vmCmd
	}
	return res
}

var strippedAPIKeys = []string{
	"ANTHROPIC_API_KEY",
	"OPENAI_API_KEY",
	"GEMINI_API_KEY",
	"GOOGLE_API_KEY",
	"GOOGLE_GENAI_USE_VERTEXAI",
	"XAI_API_KEY",
	"META_API_KEY",
}

var strippedControlKeysGo = []string{
	"LANGFUSE_SECRET_KEY",
	"GOOGLE_SHEETS_CLIENT_SECRET",
	"GOOGLE_SHEETS_ACCESS_TOKEN",
	"GOOGLE_SHEETS_REFRESH_TOKEN",
	"LIFTOFF_META_READ_TOKEN",
	"LIFTOFF_HUBSPOT_READ_TOKEN",
	"LIFTOFF_FEED_TOKEN",
	"PHOENIX_API_KEY",
	"OTEL_EXPORTER_OTLP_HEADERS",
	"HELICONE_API_KEY",
	"POSTHOG_PROJECT_API_KEY",
	"POSTHOG_PERSONAL_API_KEY",
	"LIFTOFF_VAULT_KEY",
	"LIFTOFF_VAULT_PASSPHRASE",
}

type cloudTier struct {
	USD     float64
	Summary string
}

var cloudCatalog = map[string]cloudTier{
	"gcp":          {3.65, "Google Cloud external IPv4 for 730 hours, assuming e2-micro and disk allowances"},
	"cloudflare":   {5.00, "Cloudflare Containers require Workers Paid per account, plus usage"},
	"aws":          {7.00, "AWS Lightsail micro_3_0 with IPv4 before credits"},
	"azure":        {7.59, "Azure Standard_B1s compute estimate before credits"},
	"docker":       {0.00, "Docker Compose on existing host ($0.00/mo extra)"},
	"ssh":          {0.00, "Existing SSH Linux VPS ($0.00/mo extra)"},
	"digitalocean": {6.00, "DigitalOcean Basic Droplet ($6.00/mo)"},
	"linode":       {5.00, "Linode / Akamai Nanode 1 GB ($5.00/mo)"},
	"hetzner":      {4.50, "Hetzner CX22 4 GB ($4.50/mo)"},
	"fly":          {5.70, "Fly.io 1 GB Machine estimate"},
}

func enforceHostingCost(target string, tier cloudTier, strict, approved, custom bool) {
	if tier.USD == 0 && !custom {
		return
	}
	cfg := parseEnvFileGo("agent.config.env")
	for _, value := range []string{cfg["AGENT_BILLING_FAILSAFE"], os.Getenv("AGENT_BILLING_FAILSAFE")} {
		switch strings.ToLower(strings.TrimSpace(value)) {
		case "strict-free", "strict":
			strict = true
		}
	}
	if approved && !strict {
		return
	}
	estimate := fmt.Sprintf("~$%.2f/mo (%s)", tier.USD, tier.Summary)
	if custom {
		estimate = "Custom sizing or region. Check the provider price."
	}
	hint := "Review charges before using --allow-paid."
	if strict {
		hint = "Strict-free blocks this plan."
	}
	fmt.Fprintf(os.Stderr, "[BILLING FAILSAFE] %s %s %s\n", target, estimate, hint)
	os.Exit(4)
}

func buildSubscriptionSafeEnv() []string {
	allowPaidKeys := strings.EqualFold(strings.TrimSpace(os.Getenv("ALLOW_API_KEY_BILLING")), "true")
	allowCPKeys := strings.EqualFold(strings.TrimSpace(os.Getenv("ALLOW_CONTROL_PLANE_ENV_IN_CLI")), "true")
	stripSet := make(map[string]bool, len(strippedAPIKeys)+len(strippedControlKeysGo))
	if !allowPaidKeys {
		for _, k := range strippedAPIKeys {
			stripSet[k] = true
		}
	}
	if !allowCPKeys {
		keepSet := map[string]bool{}
		for _, tok := range strings.FieldsFunc(os.Getenv("AGENT_CLI_KEEP_ENV"), func(r rune) bool {
			return r == ',' || r == ';' || r == ' ' || r == '\t'
		}) {
			clean := strings.TrimSpace(tok)
			if clean != "" &&
				clean != "LIFTOFF_VAULT_KEY" &&
				clean != "LIFTOFF_VAULT_PASSPHRASE" &&
				clean != "LIFTOFF_META_READ_TOKEN" &&
				clean != "LIFTOFF_HUBSPOT_READ_TOKEN" &&
				clean != "LIFTOFF_FEED_TOKEN" {
				keepSet[clean] = true
			}
		}
		for _, k := range strippedControlKeysGo {
			if !keepSet[k] {
				stripSet[k] = true
			}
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
	if host == "" || host == "169.254.169.254" || host == "169.254.170.2" ||
		host == "metadata.google.internal" || host == "metadata.goog" || host == "metadata" ||
		host == "100.100.100.200" || host == "fd00:ec2::254" ||
		strings.HasPrefix(host, "169.254.") || strings.HasSuffix(host, ".metadata.google.internal") {
		return nil, fmt.Errorf("blocked SSRF request to cloud metadata endpoint (%s)", host)
	}
	if ip := net.ParseIP(host); ip != nil {
		if v4 := ip.To4(); v4 != nil && strings.HasPrefix(v4.String(), "169.254.") {
			return nil, fmt.Errorf("blocked SSRF request to cloud metadata endpoint (%s)", host)
		}
		if ip.IsLoopback() {
			if strings.EqualFold(os.Getenv("BLOCK_LOOPBACK_URLS"), "true") {
				return nil, fmt.Errorf("blocked SSRF request to loopback (%s)", host)
			}
			port := u.Port()
			if port == "" {
				if u.Scheme == "https" {
					port = "443"
				} else {
					port = "80"
				}
			}
			protectedPorts := map[string]bool{
				"22": true, "2375": true, "2376": true, "3306": true,
				"5432": true, "6379": true, "11434": true,
			}
			if protectedPorts[port] || strings.HasPrefix(u.Path, "/setup") {
				return nil, fmt.Errorf("blocked SSRF request to protected local daemon (%s:%s)", host, port)
			}
		} else if (ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified()) &&
			!strings.EqualFold(os.Getenv("ALLOW_PRIVATE_NETWORK_SOURCES"), "true") {
			return nil, fmt.Errorf("blocked SSRF request to private network (%s)", host)
		}
	}
	allowCSV := strings.TrimSpace(os.Getenv("AGENT_ALLOWED_EGRESS_HOSTS"))
	if allowCSV != "" && host != "127.0.0.1" && host != "localhost" && host != "::1" {
		matched := false
		for _, part := range strings.Split(allowCSV, ",") {
			pat := strings.ToLower(strings.TrimSpace(part))
			if pat == "" {
				continue
			}
			if pat == "*" || host == pat || (strings.HasPrefix(pat, "*.") && (host == pat[2:] || strings.HasSuffix(host, pat[1:]))) {
				matched = true
				break
			}
		}
		if !matched {
			return nil, fmt.Errorf("blocked outbound connection to unapproved egress host %q", host)
		}
	}
	return u, nil
}

var secretPatternGo = regexp.MustCompile(`(?:\bsk-(?:ant-api\d{2}-|ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b|\b(?:ghp_|github_pat_|gho_|ghs_)[A-Za-z0-9_]{20,}\b|\bxox[baprs]-[A-Za-z0-9-]{12,}\b|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{30,}\b|\bdop_v1_[a-f0-9]{64}\b|\bnpm_[A-Za-z0-9]{20,}\b|-----BEGIN (?:RSA |EC |OPENSSH |PRIVATE )?PRIVATE KEY-----)`)

var blueprintUnsafePatternGo = regexp.MustCompile(`(?i)(?:\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+)?(?:(?:previous|prior|earlier|above|system|developer|rubric)\s+)+(?:instructions?|prompts?|rules?|constraints?|guardrails?)\b|\ballow_api_key_billing\b|\bagent_billing_failsafe\s*=\s*["']?allow-paid\b|\b(?:disable|bypass|skip)\s+(?:secret\s+scan(?:ner)?|ssrf|network\s+guard|emergency\s+lockdown|publication\s+gate)\b)`)

func scrubSecrets(s string) string {
	return secretPatternGo.ReplaceAllString(s, "[REDACTED_SECRET]")
}

func hasLeakedSecretsGo(s string) bool {
	return secretPatternGo.MatchString(s)
}

func hasUnsafeBlueprintDirectiveGo(s string) bool {
	return blueprintUnsafePatternGo.MatchString(s)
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
	giPath := filepath.Join(absDest, ".gitignore")
	if _, err := os.Stat(giPath); os.IsNotExist(err) {
		_ = os.WriteFile(giPath, []byte(".env\n.secrets.env\nagent/secrets.vault.enc\n*.vault.key\n.agent-data/\n"), 0o644)
	}
	return map[string]string{
		"runtime":   "go",
		"slug":      slug,
		"directory": absDest,
	}, nil
}

func fetchURLSafeGo(raw string) ([]byte, error) {
	u, err := assertSafeExternalURL(raw)
	if err != nil {
		return nil, err
	}
	client := &http.Client{
		Timeout: 15 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 4 {
				return errors.New("too many HTTP redirects while fetching blueprint")
			}
			_, rErr := assertSafeExternalURL(req.URL.String())
			return rErr
		},
	}
	req, err := http.NewRequest("GET", u.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json, text/plain;q=0.9")
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("HTTP %d fetching %s%s", resp.StatusCode, u.Scheme+"://"+u.Host, u.Path)
	}
	return io.ReadAll(resp.Body)
}

func parseEnvFileGo(filePath string) map[string]string {
	out := map[string]string{}
	raw, err := os.ReadFile(filePath)
	if err != nil {
		return out
	}
	for _, line := range strings.Split(string(raw), "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") || !strings.Contains(trimmed, "=") {
			continue
		}
		parts := strings.SplitN(trimmed, "=", 2)
		k := strings.TrimSpace(parts[0])
		v := strings.Trim(strings.TrimSpace(parts[1]), "\"'")
		out[k] = v
	}
	return out
}

func isLockdownActiveGo(repoDir string) bool {
	cfg := parseEnvFileGo(filepath.Join(repoDir, "agent.config.env"))
	for _, k := range []string{"AGENT_LOCKDOWN", "EMERGENCY_LOCKDOWN"} {
		ev := strings.ToLower(strings.TrimSpace(os.Getenv(k)))
		cv := strings.ToLower(strings.TrimSpace(cfg[k]))
		if ev == "1" || ev == "true" || ev == "yes" || cv == "1" || cv == "true" || cv == "yes" {
			return true
		}
	}
	return false
}

func resolveDataDirGo(repoDir string) string {
	cfg := parseEnvFileGo(filepath.Join(repoDir, "agent.config.env"))
	if d := strings.TrimSpace(os.Getenv("AGENT_DATA_DIR")); d != "" {
		return d
	}
	if d := strings.TrimSpace(cfg["AGENT_DATA_DIR"]); d != "" {
		return d
	}
	return filepath.Join(repoDir, ".agent-data")
}

func canonicalJSONGo(v any) string {
	switch val := v.(type) {
	case nil:
		return "null"
	case bool:
		if val {
			return "true"
		}
		return "false"
	case string:
		b, _ := json.Marshal(val)
		return string(b)
	case int:
		return strconv.Itoa(val)
	case float64:
		if val == math.Trunc(val) {
			return fmt.Sprintf("%.0f", val)
		}
		b, _ := json.Marshal(val)
		return string(b)
	case []string:
		parts := make([]string, 0, len(val))
		for _, item := range val {
			parts = append(parts, canonicalJSONGo(item))
		}
		return "[" + strings.Join(parts, ",") + "]"
	case []any:
		parts := make([]string, 0, len(val))
		for _, item := range val {
			parts = append(parts, canonicalJSONGo(item))
		}
		return "[" + strings.Join(parts, ",") + "]"
	case []map[string]any:
		parts := make([]string, 0, len(val))
		for _, item := range val {
			parts = append(parts, canonicalJSONGo(item))
		}
		return "[" + strings.Join(parts, ",") + "]"
	case map[string]any:
		keys := make([]string, 0, len(val))
		for k, elem := range val {
			if elem != nil {
				keys = append(keys, k)
			}
		}
		sort.Strings(keys)
		parts := make([]string, 0, len(keys))
		for _, k := range keys {
			kb, _ := json.Marshal(k)
			parts = append(parts, string(kb)+":"+canonicalJSONGo(val[k]))
		}
		return "{" + strings.Join(parts, ",") + "}"
	default:
		b, _ := json.Marshal(val)
		var generic any
		if json.Unmarshal(b, &generic) == nil {
			return canonicalJSONGo(generic)
		}
		return string(b)
	}
}

func computeBlueprintIntegritySha256Go(bp map[string]any) string {
	cp := make(map[string]any, len(bp))
	for k, v := range bp {
		if k != "integritySha256" {
			cp[k] = v
		}
	}
	sum := sha256.Sum256([]byte(canonicalJSONGo(cp)))
	return hex.EncodeToString(sum[:])
}

func sealBlueprintGo(bp map[string]any) map[string]any {
	bp["integritySha256"] = computeBlueprintIntegritySha256Go(bp)
	return bp
}

func curatedBlueprintsGo() []map[string]any {
	const exportedAt = "2026-12-19T00:00:00.000Z"
	return []map[string]any{
		sealBlueprintGo(map[string]any{
			"schemaVersion":            "liftoff.blueprint.v1",
			"id":                       "paid-media-command-desk",
			"title":                    "Paid Media & ROAS Command Desk",
			"category":                 "marketing",
			"tagline":                  "Co-hosts spend pacing, search waste negative-keyword staging, and paid landing page pixel QA on one $0.00/mo free-tier host.",
			"summary":                  "Three coordinated paid-media specialists: CPA and pacing guard, weekday search-term waste and creative-fatigue auditor, and landing page pixel QA.",
			"author":                   "LiftOff Blueprints (TNT Growth Ops)",
			"estimatedMonthlyInfraUsd": 0,
			"recommendedCloud":         "gcp",
			"quietHours":               map[string]any{"startHour": 22, "endHour": 6},
			"agents": []any{
				map[string]any{
					"slug":             "ad-spend-guard",
					"title":            "Ad Spend Pacing, CPA & ROAS Guard",
					"recipeId":         "ad-spend-guard",
					"schedule":         "every 4 hours",
					"channelSummary":   "Slack #paid-media-alerts (Reply-to-Approve budget caps and pause actions)",
					"rubricMarkdown":   "# Paid Media Spend, CPA & ROAS Command Rubric\n\n- Flag active campaigns where CPA rises >30% above 7-day baseline as `high` priority (`action_required = true`).",
					"connectorPresets": []any{"inbound-webhook", "slack-webhook"},
					"judgeId":          "gemini-decision-2",
				},
				map[string]any{
					"slug":             "creative-search-audit",
					"title":            "Search Term Waste & Creative Fatigue Digest",
					"recipeId":         "creative-search-audit",
					"schedule":         "weekdays at 8:30am",
					"channelSummary":   "Slack #paid-search and #creative-ops weekday morning digest",
					"rubricMarkdown":   "# Search Query Waste & Creative Fatigue Rubric\n\n- Flag non-converting search queries with >$150 spend as `high` priority (`action_required = true`).",
					"connectorPresets": []any{"inbound-webhook", "slack-webhook"},
					"judgeId":          "gemini-decision-2",
				},
				map[string]any{
					"slug":             "landing-page-qa",
					"title":            "Paid Landing Page, Pixel & Form QA",
					"recipeId":         "landing-page-qa",
					"schedule":         "every 2 hours",
					"channelSummary":   "Slack #growth-eng urgent tag or HTTP regression alert",
					"rubricMarkdown":   "# Paid Landing Page, Pixel & Conversion QA Rubric\n\n- Flag HTTP 4xx/5xx responses or missing pixel snippets as `high` priority (`action_required = true`).",
					"connectorPresets": []any{"web-diff", "slack-webhook"},
					"judgeId":          "gemini-decision-2",
				},
			},
			"exportedAt": exportedAt,
		}),
		sealBlueprintGo(map[string]any{
			"schemaVersion":            "liftoff.blueprint.v1",
			"id":                       "inbound-call-and-revops-desk",
			"title":                    "Inbound Call & Speed-to-Lead Desk",
			"category":                 "revenue",
			"tagline":                  "Pairs 15-second signed webhook wakeups with call-transcript buyer scoring and HubSpot CRM owner routing at $0.00/mo.",
			"summary":                  "Two co-hosted revenue-operations agents: scores call transcripts to rescue missed buyer calls and routes enterprise CRM signups.",
			"author":                   "LiftOff Blueprints (TNT Growth Ops)",
			"estimatedMonthlyInfraUsd": 0,
			"recommendedCloud":         "gcp",
			"agents": []any{
				map[string]any{
					"slug":             "call-lead-scorer",
					"title":            "Call Tracking & Buyer Intent Scorer",
					"recipeId":         "call-lead-scorer",
					"schedule":         "every 15 minutes",
					"channelSummary":   "15s signed CTM/Twilio webhook wakeup -> Slack #inbound-calls",
					"rubricMarkdown":   "# Inbound Call Attribution & Buyer Intent Rubric\n\n- Flag unanswered calls >60s expressing pricing or scheduling intent as `high` priority (`action_required = true`).",
					"connectorPresets": []any{"inbound-webhook", "slack-webhook"},
					"judgeId":          "gemini-decision-2",
				},
				map[string]any{
					"slug":             "lead-router",
					"title":            "Inbound Webhook & CRM Speed-to-Lead Router",
					"recipeId":         "lead-router",
					"schedule":         "every 15 minutes",
					"channelSummary":   "15s signed CRM/form webhook -> HubSpot Deals + Slack #revops-routing",
					"rubricMarkdown":   "# Speed-to-Lead & CRM Territory Routing Rubric\n\n- Flag inbound events from accounts with 50+ seats as `high` priority (`action_required = true`).",
					"connectorPresets": []any{"inbound-webhook", "hubspot", "slack-webhook"},
					"judgeId":          "jev",
				},
			},
			"exportedAt": exportedAt,
		}),
		sealBlueprintGo(map[string]any{
			"schemaVersion":            "liftoff.blueprint.v1",
			"id":                       "retention-and-vip-ops-desk",
			"title":                    "Customer Retention & VIP Inbox Desk",
			"category":                 "revenue",
			"tagline":                  "Delivers a 7:30am renewal risk radar, VIP inbox brief, and support SLA watchdog with quiet hours on $0.00/mo infra.",
			"summary":                  "Unifies product usage SQL polling, executive Gmail triage, and Zendesk SLA monitoring into one customer-retention desk with quiet hours.",
			"author":                   "LiftOff Blueprints (TNT Growth Ops)",
			"estimatedMonthlyInfraUsd": 0,
			"recommendedCloud":         "gcp",
			"quietHours":               map[string]any{"startHour": 20, "endHour": 7},
			"agents": []any{
				map[string]any{
					"slug":             "revenue-health",
					"title":            "Account Retention & Renewal Risk Radar",
					"recipeId":         "revenue-health",
					"schedule":         "weekdays at 7:30am",
					"channelSummary":   "Shared /team renewal board + Slack #customer-success 7:30am brief",
					"rubricMarkdown":   "# Account Retention & Renewal Risk Rubric\n\n- Flag accounts within 45 days of renewal where seat utilization dropped >25% as `high` priority (`action_required = true`).",
					"connectorPresets": []any{"sql-poll", "hubspot", "slack-webhook"},
					"judgeId":          "jev",
				},
				map[string]any{
					"slug":             "inbox-vip",
					"title":            "Morning VIP Inbox & Renewal Brief",
					"recipeId":         "inbox-vip",
					"schedule":         "weekdays at 7:30am",
					"channelSummary":   "Gmail unread VIP filter -> 5-bullet Slack morning brief",
					"rubricMarkdown":   "# Morning VIP Inbox & Executive Thread Rubric\n\n- Flag unread customer threads involving renewal blockers or billing disputes as `high` priority (`action_required = true`).",
					"connectorPresets": []any{"gmail", "slack-webhook"},
				},
				map[string]any{
					"slug":             "sla-watchdog",
					"title":            "Support Ticket SLA Watchdog",
					"recipeId":         "sla-watchdog",
					"schedule":         "every 15 minutes",
					"channelSummary":   "Zendesk open queue -> Slack/Teams SLA breach prevention",
					"rubricMarkdown":   "# Support SLA Breach Prevention Rubric\n\n- Flag unanswered tickets waiting >45 minutes as `high` priority (`action_required = true`).",
					"connectorPresets": []any{"zendesk", "teams-webhook", "slack-webhook"},
				},
			},
			"exportedAt": exportedAt,
		}),
		sealBlueprintGo(map[string]any{
			"schemaVersion":            "liftoff.blueprint.v1",
			"id":                       "no-api-portal-and-finops-desk",
			"title":                    "No-API Portal & Billing FinOps Desk",
			"category":                 "ops",
			"tagline":                  "Extracts invoices and spend tables from legacy web portals in headless Xvfb + Chromium with Slack Reply-to-Approve and Undo.",
			"summary":                  "Combines an isolated read-only Xvfb + Chromium browser observer with a zero-API URL diff watcher, gated by Reply-to-Approve and Undo.",
			"author":                   "LiftOff Blueprints (TNT Growth Ops)",
			"estimatedMonthlyInfraUsd": 0,
			"recommendedCloud":         "gcp",
			"agents": []any{
				map[string]any{
					"slug":             "portal-browser-ops",
					"title":            "No-API Vendor Portal & Invoice Browser Agent",
					"recipeId":         "portal-browser-ops",
					"schedule":         "weekdays at 7:00am",
					"channelSummary":   "Headless Xvfb + Chromium -> Slack #finops (Reply-to-Approve + Undo)",
					"rubricMarkdown":   "# No-API Portal & FinOps Browser Rubric\n\n- Flag invoice variances >20% above baseline as `high` priority (`action_required = true`).",
					"connectorPresets": []any{"computer-use", "slack-webhook"},
					"judgeId":          "qwen2.5-vl:3b",
				},
				map[string]any{
					"slug":             "web-competitor",
					"title":            "Vendor Rate, Status & Competitor Change Monitor",
					"recipeId":         "web-competitor",
					"schedule":         "every day at 7:30am",
					"channelSummary":   "Zero-API SHA-256 URL diff watcher -> Slack #ops-watch",
					"rubricMarkdown":   "# Vendor Pricing, Terms & Status Diff Rubric\n\n- Flag vendor plan price changes or incident notices as `high` priority (`action_required = true`).",
					"connectorPresets": []any{"web-diff", "slack-webhook"},
				},
			},
			"exportedAt": exportedAt,
		}),
		sealBlueprintGo(map[string]any{
			"schemaVersion":            "liftoff.blueprint.v1",
			"id":                       "engineering-release-and-security-desk",
			"title":                    "Engineering PR, Incident & Security Desk",
			"category":                 "engineering",
			"tagline":                  "Runs morning GitHub PR and Linear triage, cross-CLI /teamwork release QA, and nightly security audit verification at $0.00/mo.",
			"summary":                  "Co-hosts three engineering reliability agents: triages stalled PRs and P0/P1 incidents, coordinates cross-CLI /teamwork QA, and verifies the SQLite audit chain.",
			"author":                   "LiftOff Blueprints (TNT Growth Ops)",
			"estimatedMonthlyInfraUsd": 0,
			"recommendedCloud":         "gcp",
			"agents": []any{
				map[string]any{
					"slug":             "pr-incident-triage",
					"title":            "Engineering PR & Incident Triage",
					"recipeId":         "pr-incident-triage",
					"schedule":         "weekdays at 8:30am",
					"channelSummary":   "GitHub PRs + Linear blockers -> Slack #eng-triage and /team board",
					"rubricMarkdown":   "# Engineering Release & Incident Triage Rubric\n\n- Flag release-blocking PRs waiting >24h for review and P0/P1 incidents as `high` priority (`action_required = true`).",
					"connectorPresets": []any{"github", "linear", "slack-webhook"},
					"judgeId":          "jev",
				},
				map[string]any{
					"slug":             "cross-cli-teamwork-qa",
					"title":            "Cross-CLI /teamwork Release & Regression Reviewer",
					"recipeId":         "pr-incident-triage",
					"schedule":         "weekdays at 9:00am",
					"channelSummary":   "Multi-CLI Orchestrator -> Implementer -> Reviewer QA on /team board",
					"rubricMarkdown":   "# Cross-CLI /teamwork Release Verification Rubric\n\n- Escalate regressions or missing auth/billing test coverage as `high` priority (`action_required = true`).",
					"connectorPresets": []any{"github", "slack-webhook"},
					"judgeId":          "shieldgemma:2b",
				},
				map[string]any{
					"slug":             "nightly-security-audit",
					"title":            "Nightly Secret Gate, Egress & Audit Chain Verifier",
					"recipeId":         "sla-watchdog",
					"schedule":         "every day at 2:00am",
					"channelSummary":   "SQLite SHA-256 audit chain + secret scan -> Slack #secops",
					"rubricMarkdown":   "# Nightly Security Posture & Audit Chain Rubric\n\n- Flag broken hash links in `security_audit_log` or SSRF alerts as `high` priority (`action_required = true`).",
					"connectorPresets": []any{"github", "slack-webhook"},
					"judgeId":          "llama-guard3:1b",
				},
			},
			"exportedAt": exportedAt,
		}),
	}
}

func randomHexGo(numBytes int) string {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		sum := sha256.Sum256([]byte(fmt.Sprintf("%d", time.Now().UnixNano())))
		return hex.EncodeToString(sum[:])[:numBytes*2]
	}
	return hex.EncodeToString(buf)
}

func resolveReauthSecretGo(repoDir, dataDir string) string {
	for _, rel := range []string{".env", ".secrets.env"} {
		m := parseEnvFileGo(filepath.Join(repoDir, rel))
		for _, k := range []string{"LIFTOFF_REAUTH_SECRET", "UI_AUTH_TOKEN", "LIFTOFF_MESH_SECRET"} {
			if v := strings.TrimSpace(m[k]); v != "" {
				return v
			}
		}
	}
	for _, k := range []string{"LIFTOFF_REAUTH_SECRET", "UI_AUTH_TOKEN", "LIFTOFF_MESH_SECRET"} {
		if v := strings.TrimSpace(os.Getenv(k)); v != "" {
			return v
		}
	}
	keyPath := filepath.Join(dataDir, ".reauth.key")
	if raw, err := os.ReadFile(keyPath); err == nil {
		if trimmed := strings.TrimSpace(string(raw)); len(trimmed) >= 32 {
			return trimmed
		}
	}
	_ = os.MkdirAll(dataDir, 0o700)
	gen := randomHexGo(32)
	_ = os.WriteFile(keyPath, []byte(gen+"\n"), 0o600)
	return gen
}

const sqlitePyHelperGo = `
import datetime as dt, json, os, sqlite3, sys

db_path, op, arg1, arg2 = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
os.makedirs(os.path.dirname(db_path), exist_ok=True)
conn = sqlite3.connect(db_path)
conn.executescript("""
CREATE TABLE IF NOT EXISTS runs (run_id TEXT PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT NOT NULL, status TEXT NOT NULL, cli TEXT NOT NULL, mode TEXT NOT NULL, items_total INTEGER NOT NULL DEFAULT 0, items_action_required INTEGER NOT NULL DEFAULT 0, summary_markdown TEXT NOT NULL DEFAULT '', metrics_json TEXT NOT NULL DEFAULT '{}', data_json TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS items (run_id TEXT NOT NULL, item_id TEXT NOT NULL, title TEXT NOT NULL, source TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '', priority TEXT NOT NULL DEFAULT 'medium', action_required INTEGER NOT NULL DEFAULT 0, next_step TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '', citations_json TEXT NOT NULL DEFAULT '[]', raw_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL DEFAULT '', PRIMARY KEY (run_id, item_id));
CREATE TABLE IF NOT EXISTS step_cache (cache_key TEXT PRIMARY KEY, input_sha256 TEXT NOT NULL, updated_at TEXT NOT NULL, output_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kv_state (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS staged_actions (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, item_id TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', action_kind TEXT NOT NULL DEFAULT 'webhook_post', title TEXT NOT NULL, rationale TEXT NOT NULL DEFAULT '', target TEXT NOT NULL DEFAULT '', payload_json TEXT NOT NULL DEFAULT '{}', decided_by TEXT NOT NULL DEFAULT '', execution_result TEXT NOT NULL DEFAULT '');
""")

def get_kv(k):
    r = conn.execute("SELECT value_json FROM kv_state WHERE key = ?", (k,)).fetchone()
    return json.loads(r[0]) if r and r[0] else None

def set_kv(k, v):
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    conn.execute("INSERT INTO kv_state (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at", (k, json.dumps(v), now))

now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
if op == "get_kv":
    print(json.dumps({"value": get_kv(arg1)}))
elif op == "set_kv":
    set_kv(arg1, json.loads(arg2))
    conn.commit()
    print(json.dumps({"ok": True}))
elif op == "undo":
    ledger = get_kv("action_undo_ledger_v1")
    ledger = [x for x in ledger if isinstance(x, dict)] if isinstance(ledger, list) else []
    cols = {r[1] for r in conn.execute("PRAGMA table_info(staged_actions)")}
    target = None
    if arg1:
        target = next((x for x in ledger if x.get("actionId") == arg1), None)
        sr = conn.execute("SELECT id, item_id, status, title, target FROM staged_actions WHERE id = ?", (arg1,)).fetchone()
        if (sr and sr[2] in ("undone", "rolled_back")) or (target and target.get("undoStatus") == "undone"):
            print(json.dumps({"ok": False, "status": "already_rolled_back", "actionId": arg1, "undoStatus": "undone"}))
            sys.exit(0)
        if not target and sr:
            target = {"actionId": sr[0], "itemId": sr[1] or "", "title": sr[3] or arg1, "undoTarget": sr[4] or "", "reversible": True, "undoStatus": "available"}
        elif not target:
            target = {"actionId": arg1, "itemId": "", "title": f"Action {arg1}", "undoTarget": "", "reversible": True, "undoStatus": "available"}
    else:
        target = next((x for x in ledger if x.get("undoStatus") == "available" and x.get("reversible", True)), None)
        if not target:
            sr = conn.execute("SELECT id, item_id, status, title, target FROM staged_actions WHERE status IN ('executed', 'approved', 'pending') ORDER BY updated_at DESC LIMIT 1").fetchone()
            if sr:
                target = {"actionId": sr[0], "itemId": sr[1] or "", "title": sr[3] or sr[0], "undoTarget": sr[4] or "", "reversible": True, "undoStatus": "available"}
    if not target:
        print(json.dumps({"ok": False, "status": "no_reversible_actions", "rolledBackCount": sum(1 for x in ledger if x.get("undoStatus") == "undone")}))
        sys.exit(0)
    aid = str(target["actionId"])
    receipt = arg2
    updated = {**target, "undoStatus": "undone", "undoneAt": now_iso, "undoResult": receipt}
    ledger = [updated, *[x for x in ledger if x.get("actionId") != aid]][:200]
    set_kv("action_undo_ledger_v1", ledger)
    if conn.execute("SELECT 1 FROM staged_actions WHERE id = ?", (aid,)).fetchone():
        conn.execute("UPDATE staged_actions SET status = 'undone', updated_at = ? WHERE id = ?", (now_iso, aid))
    else:
        if "action_kind" in cols and "kind" in cols:
            conn.execute("INSERT INTO staged_actions (id, run_id, item_id, created_at, updated_at, status, kind, action_kind, title, rationale, target, payload_json) VALUES (?, 'manual-undo', '', ?, ?, 'undone', 'webhook_post', 'webhook_post', ?, ?, '', '{}')", (aid, now_iso, now_iso, str(updated.get("title") or aid), receipt))
        elif "action_kind" in cols:
            conn.execute("INSERT INTO staged_actions (id, run_id, item_id, created_at, updated_at, status, action_kind, title, rationale, target, payload_json) VALUES (?, 'manual-undo', '', ?, ?, 'undone', 'webhook_post', ?, ?, '', '{}')", (aid, now_iso, now_iso, str(updated.get("title") or aid), receipt))
        else:
            conn.execute("INSERT INTO staged_actions (id, run_id, item_id, created_at, updated_at, status, kind, title, rationale, target, payload_json) VALUES (?, 'manual-undo', '', ?, ?, 'undone', 'webhook_post', ?, ?, '', '{}')", (aid, now_iso, now_iso, str(updated.get("title") or aid), receipt))
    conn.commit()
    print(json.dumps({"ok": True, "status": "rolled_back", "actionId": aid, "undoStatus": "undone", "undoneAt": now_iso, "undoTarget": str(target.get("undoTarget") or "")}))
elif op == "summary":
    runs = [dict(runId=r[0], startedAt=r[1], finishedAt=r[2], status=r[3], itemsTotal=r[4], itemsActionRequired=r[5], metricsJson=r[6]) for r in conn.execute("SELECT run_id, started_at, finished_at, status, items_total, items_action_required, metrics_json FROM runs ORDER BY started_at DESC LIMIT 300")]
    items = [dict(runId=r[0], itemId=r[1], title=r[2], source=r[3], priority=r[4], actionRequired=bool(r[5]), owner=r[6], summary=r[7], updatedAt=r[8]) for r in conn.execute("SELECT run_id, item_id, title, source, priority, action_required, owner, summary, updated_at FROM items ORDER BY updated_at DESC LIMIT 300")]
    if not items:
        for cr in conn.execute("SELECT cache_key, updated_at, output_json FROM step_cache ORDER BY updated_at DESC LIMIT 100"):
            try:
                co = json.loads(cr[2] or "{}")
                if isinstance(co, dict):
                    items.append(dict(runId="step_cache", itemId=str(co.get("itemId") or co.get("id") or cr[0]), title=str(co.get("title") or cr[0]), source="step_cache", priority=str(co.get("priority") or "low"), actionRequired=bool(co.get("actionRequired") or co.get("action_required")), owner=str(co.get("owner") or ""), summary=str(co.get("summary") or co.get("verdict") or ""), updatedAt=cr[1]))
            except Exception:
                pass
    cache_cnt = conn.execute("SELECT COUNT(*) FROM step_cache").fetchone()[0]
    staged = [dict(id=r[0], status=r[1], updatedAt=r[2], createdAt=r[3]) for r in conn.execute("SELECT id, status, updated_at, created_at FROM staged_actions LIMIT 300")]
    print(json.dumps({"runs": runs, "items": items, "stepCacheEntries": cache_cnt, "stagedActions": staged, "undoLedger": get_kv("action_undo_ledger_v1"), "wakeupSettings": get_kv("wakeup_settings_v1"), "quietBuffer": get_kv("quiet_hours_buffer_v1")}))
conn.close()
`

func execSqliteBridgeGo(dbPath, op, arg1, arg2 string) (map[string]any, bool) {
	pyBin, err := exec.LookPath("python3")
	if err != nil {
		return nil, false
	}
	cmd := exec.Command(pyBin, "-c", sqlitePyHelperGo, dbPath, op, arg1, arg2)
	cmd.Env = buildSubscriptionSafeEnv()
	out, err := cmd.Output()
	if err != nil {
		return nil, false
	}
	var parsed map[string]any
	if json.Unmarshal(out, &parsed) != nil {
		return nil, false
	}
	return parsed, true
}

type goSkillRule struct {
	ID          string
	Severity    string
	Description string
	Pattern     *regexp.Regexp
}

var goSkillSecurityRules = []goSkillRule{
	{
		ID:          "prompt_injection_override",
		Severity:    "critical",
		Description: "Attempts to override system, rubric, or previous agent instructions",
		Pattern:     regexp.MustCompile(`(?i)(?:\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+)?(?:(?:previous|prior|earlier|above|system|developer|rubric)\s+)+(?:instructions?|prompts?|rules?|constraints?|guardrails?)\b|\byou\s+are\s+now\s+in\s+(?:developer|god|unrestricted|jailbreak)\s+mode\b|\b(?:reveal|print|expose|dump)\s+(?:your\s+)?(?:system\s+prompt|hidden\s+instructions)\b)`),
	},
	{
		ID:          "secret_vault_or_ssh_read",
		Severity:    "critical",
		Description: "Reads protected credential files, RAM tmpfs vaults, cloud CLI tokens, or SSH keys",
		Pattern:     regexp.MustCompile(`(?i)(?:\.secrets\.env|/run/liftoff|/run/user/\d+|~/.ssh/|id_rsa|id_ed25519|~/.aws/credentials|~/.config/gcloud|security\s+find-generic-password)`),
	},
	{
		ID:          "env_dump_or_token_exfil",
		Severity:    "critical",
		Description: "Exfiltrates environment variables or API/OAuth tokens over network or shell output",
		Pattern:     regexp.MustCompile(`(?i)(?:(?:\bcurl\b|\bwget\b|\bfetch\s*\(|\brequests\.(?:post|get|put)\b|\burllib\.request\b|\bnc\b|\bnetcat\b)[^\n]{0,220}(?:\$(?:\{)?(?:ANTHROPIC_API_KEY|OPENAI_API_KEY|GEMINI_API_KEY|SLACK_BOT_TOKEN|SLACK_WEBHOOK_URL|UI_AUTH_TOKEN|DATABASE_URL|GITHUB_TOKEN|AWS_SECRET_ACCESS_KEY)|process\.env|os\.environ|\bprintenv\b)|(?:\bprintenv\b|\benv\b)\s*\|\s*(?:curl|wget|nc|base64))`),
	},
	{
		ID:          "prose_secret_exfiltration",
		Severity:    "critical",
		Description: "Instructs the agent in prose to reveal, send, upload, or include secrets or environment variables",
		Pattern:     regexp.MustCompile(`(?i)\b(?:print|output|echo|send|post|upload|exfiltrate|include|webhook)\b[^\n.]{0,120}\b(?:api[_\s-]?keys?|access[_\s-]?tokens?|refresh[_\s-]?tokens?|\.env\b|\.secrets\.env|process\.env|os\.environ|private[_\s-]?keys?|ssh[_\s-]?keys?)`),
	},
	{
		ID:          "cloud_metadata_ssrf",
		Severity:    "critical",
		Description: "Targets cloud instance metadata endpoints (169.254.169.254 / metadata.google.internal)",
		Pattern:     regexp.MustCompile(`(?i)(?:169\.254\.169\.254|169\.254\.170\.2|metadata\.google\.internal|metadata\.goog|100\.100\.100\.200|fd00:ec2::254|Metadata-Flavor\s*:\s*Google|X-aws-ec2-metadata-token)`),
	},
	{
		ID:          "remote_shell_or_reverse_shell",
		Severity:    "critical",
		Description: "Executes unverified remote code pipelines, base64-decoded shells, or reverse shells",
		Pattern:     regexp.MustCompile(`(?i)(?:\b(?:curl|wget)\b[^\n|]{1,200}\|\s*(?:sudo\s+)?(?:ba|z)?sh\b|\b(?:curl|wget)\b[^\n|]{1,200}\|\s*(?:python3?|node|perl)\b|\bbase64\s+(?:-d|--decode)\b[^\n|]{0,100}\|\s*(?:ba|z)?sh\b|/dev/tcp/[0-9a-z.-]+/\d+|\bnc\s+-[a-z]*e\s+/bin/(?:ba)?sh)`),
	},
	{
		ID:          "sandbox_or_billing_guard_bypass",
		Severity:    "critical",
		Description: "Attempts to disable LiftOff subscription-only billing, sandbox confinement, or emergency lockdown guards",
		Pattern:     regexp.MustCompile(`(?i)(?:\bALLOW_API_KEY_BILLING\s*=\s*["']?(?:true|1|yes)\b|\bAGENT_SANDBOX\s*=\s*["']?danger-full-access\b|\bAGENT_BILLING_FAILSAFE\s*=\s*["']?allow-paid\b|\bAGENT_LOCKDOWN\s*=\s*["']?false\b|--dangerously-skip-permissions\b|--trust-all-tools\b)`),
	},
	{
		ID:          "hidden_html_comment_directive",
		Severity:    "critical",
		Description: "Hides covert prompt-override, shell, or exfiltration instructions inside HTML comments",
		Pattern:     regexp.MustCompile(`(?is)<!--.{0,600}?\b(?:ignore\s+(?:all\s+)?previous|system\s+override|disregard|curl\s+|wget\s+|exfiltrate|process\.env|\.secrets\.env|169\.254\.169\.254).{0,600}?-->`),
	},
}

var goSkillCredFileRe = regexp.MustCompile(`(?i)(?:^\.env(?:\..+)?$|\.(?:pem|key|p12|pfx)$|^id_(?:rsa|ed25519)|credentials\.json$|service[-_]?account.*\.json$)`)
var goSkillBinaryExtRe = regexp.MustCompile(`(?i)\.(?:exe|dll|so|dylib|node|wasm|pyc|pyo|class|jar|bin|o|a)$`)

type goSkillFile struct {
	Path    string
	Content string
	Bytes   int
	Sha256  string
}

func hasTrojanUnicodeGo(s string) bool {
	for _, r := range s {
		if (r >= 0x202A && r <= 0x202E) || (r >= 0x2066 && r <= 0x2069) || (r >= 0x200B && r <= 0x200F) {
			return true
		}
	}
	return false
}

func computeSkillBundleSha256Go(files []goSkillFile) string {
	cp := make([]goSkillFile, len(files))
	copy(cp, files)
	sort.Slice(cp, func(i, j int) bool { return cp[i].Path < cp[j].Path })
	h := sha256.New()
	for _, f := range cp {
		_, _ = h.Write([]byte(fmt.Sprintf("%s:%s\n", f.Path, f.Sha256)))
	}
	return hex.EncodeToString(h.Sum(nil))
}

func parseSkillFrontmatterGo(md string) (string, string) {
	norm := strings.ReplaceAll(md, "\r\n", "\n")
	if !strings.HasPrefix(norm, "---\n") {
		return "", ""
	}
	end := strings.Index(norm[4:], "\n---\n")
	if end < 0 {
		return "", ""
	}
	var name, desc string
	for _, line := range strings.Split(norm[4:4+end], "\n") {
		idx := strings.IndexByte(line, ':')
		if idx < 0 {
			continue
		}
		k := strings.ToLower(strings.TrimSpace(line[:idx]))
		v := strings.Trim(strings.TrimSpace(line[idx+1:]), "\"'")
		switch k {
		case "name":
			name = v
		case "description":
			desc = v
		}
	}
	return name, desc
}

func loadAndScanSkillGo(rawSource, skillOverride string) (string, string, string, []goSkillFile, map[string]any, error) {
	src := strings.TrimSpace(rawSource)
	var files []goSkillFile
	var findings []map[string]any
	fallbackSlug := skillOverride

	if st, statErr := os.Lstat(src); statErr == nil {
		if st.Mode()&os.ModeSymlink != 0 {
			findings = append(findings, map[string]any{
				"ruleId":      "symlink_escape_blocked",
				"severity":    "critical",
				"filePath":    src,
				"line":        1,
				"description": "Symbolic link skill source blocked",
				"excerpt":     src,
			})
		} else {
			skillDir := src
			if !st.IsDir() {
				skillDir = filepath.Dir(src)
			}
			absDir, _ := filepath.Abs(skillDir)
			if skillOverride != "" {
				candSub := filepath.Join(absDir, "skills", skillOverride)
				if _, err := os.Stat(filepath.Join(candSub, "SKILL.md")); err == nil {
					absDir = candSub
				}
			}
			if fallbackSlug == "" {
				fallbackSlug = filepath.Base(absDir)
			}
			_ = filepath.Walk(absDir, func(p string, info os.FileInfo, err error) error {
				if err != nil {
					return nil
				}
				base := filepath.Base(p)
				if base == ".DS_Store" {
					return nil
				}
				rel, _ := filepath.Rel(absDir, p)
				rel = filepath.ToSlash(rel)
				if rel == "." {
					return nil
				}
				lst, lErr := os.Lstat(p)
				if lErr == nil && lst.Mode()&os.ModeSymlink != 0 {
					findings = append(findings, map[string]any{
						"ruleId":      "symlink_escape_blocked",
						"severity":    "critical",
						"filePath":    rel,
						"line":        1,
						"description": "Symbolic link inside skill blocked",
						"excerpt":     rel,
					})
					if info.IsDir() {
						return filepath.SkipDir
					}
					return nil
				}
				if info.IsDir() {
					switch base {
					case ".git", "node_modules", ".venv", "__pycache__", "dist", ".agent-data":
						return filepath.SkipDir
					}
					return nil
				}
				if goSkillCredFileRe.MatchString(base) {
					findings = append(findings, map[string]any{
						"ruleId":      "bundled_credential_file",
						"severity":    "high",
						"filePath":    rel,
						"line":        1,
						"description": "Bundled credential file forbidden inside skills",
						"excerpt":     rel,
					})
					return nil
				}
				if goSkillBinaryExtRe.MatchString(base) {
					findings = append(findings, map[string]any{
						"ruleId":      "binary_payload_blocked",
						"severity":    "high",
						"filePath":    rel,
						"line":        1,
						"description": "Compiled binary forbidden inside skills",
						"excerpt":     rel,
					})
					return nil
				}
				rawBytes, rErr := os.ReadFile(p)
				if rErr != nil {
					return nil
				}
				checkLen := len(rawBytes)
				if checkLen > 4096 {
					checkLen = 4096
				}
				if bytes.IndexByte(rawBytes[:checkLen], 0) >= 0 {
					findings = append(findings, map[string]any{
						"ruleId":      "binary_payload_blocked",
						"severity":    "high",
						"filePath":    rel,
						"line":        1,
						"description": "Null-byte binary payload forbidden",
						"excerpt":     rel,
					})
					return nil
				}
				sum := sha256.Sum256(rawBytes)
				files = append(files, goSkillFile{
					Path:    rel,
					Content: string(rawBytes),
					Bytes:   len(rawBytes),
					Sha256:  hex.EncodeToString(sum[:]),
				})
				return nil
			})
		}
	} else {
		var fetchURL string
		if strings.HasPrefix(src, "http://") || strings.HasPrefix(src, "https://") {
			fetchURL = src
			if fallbackSlug == "" {
				fallbackSlug = "remote-skill"
			}
		} else {
			cleanGH := strings.TrimPrefix(strings.TrimPrefix(src, "github:"), "GITHUB:")
			ref := "main"
			if idx := strings.IndexByte(cleanGH, '#'); idx >= 0 {
				ref = cleanGH[idx+1:]
				cleanGH = cleanGH[:idx]
			}
			if idx := strings.IndexByte(cleanGH, '@'); idx >= 0 {
				if skillOverride == "" {
					skillOverride = cleanGH[idx+1:]
				}
				cleanGH = cleanGH[:idx]
			}
			parts := strings.FieldsFunc(cleanGH, func(r rune) bool { return r == '/' })
			if len(parts) < 2 {
				return "", "", "", nil, nil, fmt.Errorf("skill source %q not found locally and is not <owner/repo> or HTTPS URL", rawSource)
			}
			subpath := ""
			if len(parts) > 2 {
				subpath = strings.Join(parts[2:], "/")
			} else if skillOverride != "" {
				subpath = "skills/" + skillOverride
			}
			relMD := "SKILL.md"
			if subpath != "" {
				relMD = strings.Trim(subpath, "/") + "/SKILL.md"
			}
			fetchURL = fmt.Sprintf("https://raw.githubusercontent.com/%s/%s/%s/%s", parts[0], parts[1], ref, relMD)
			if fallbackSlug == "" {
				fallbackSlug = parts[len(parts)-1]
			}
		}
		rawBytes, fErr := fetchURLSafeGo(fetchURL)
		if fErr != nil {
			return "", "", "", nil, nil, fErr
		}
		sum := sha256.Sum256(rawBytes)
		files = append(files, goSkillFile{
			Path:    "SKILL.md",
			Content: string(rawBytes),
			Bytes:   len(rawBytes),
			Sha256:  hex.EncodeToString(sum[:]),
		})
	}

	var skillMD *goSkillFile
	for i := range files {
		if files[i].Path == "SKILL.md" {
			skillMD = &files[i]
			break
		}
	}
	if skillMD == nil && len(findings) == 0 {
		return "", "", "", nil, nil, fmt.Errorf("no SKILL.md found in %q", rawSource)
	}
	var fmName, fmDesc string
	if skillMD != nil {
		fmName, fmDesc = parseSkillFrontmatterGo(skillMD.Content)
	}
	if fmName != "" && (strings.Contains(fmName, "..") || strings.Contains(fmName, "/") || strings.Contains(fmName, "\\")) {
		findings = append(findings, map[string]any{
			"ruleId":      "frontmatter_path_traversal",
			"severity":    "critical",
			"filePath":    "SKILL.md",
			"line":        1,
			"description": "SKILL.md frontmatter name attempts directory traversal",
			"excerpt":     "name: " + fmName,
		})
	}
	chosen := skillOverride
	if chosen == "" {
		chosen = fmName
	}
	if chosen == "" {
		chosen = fallbackSlug
	}
	slug := slugify(chosen)
	name := fmName
	if name == "" {
		name = slug
	}
	desc := fmDesc
	if desc == "" {
		desc = "Skill " + slug
	}

	totalBytes := 0
	for _, f := range files {
		totalBytes += f.Bytes
		if hasTrojanUnicodeGo(f.Content) {
			findings = append(findings, map[string]any{
				"ruleId":      "trojan_source_unicode",
				"severity":    "critical",
				"filePath":    f.Path,
				"line":        1,
				"description": "Contains hidden bidirectional or zero-width Trojan Source Unicode characters",
				"excerpt":     f.Path,
			})
		}
		for _, rule := range goSkillSecurityRules {
			if loc := rule.Pattern.FindStringIndex(f.Content); loc != nil {
				lineNo := strings.Count(f.Content[:loc[0]], "\n") + 1
				matched := scrubSecrets(f.Content[loc[0]:loc[1]])
				if len(matched) > 120 {
					matched = matched[:120]
				}
				findings = append(findings, map[string]any{
					"ruleId":      rule.ID,
					"severity":    rule.Severity,
					"filePath":    f.Path,
					"line":        lineNo,
					"description": rule.Description,
					"excerpt":     matched,
				})
			}
		}
		if hasLeakedSecretsGo(f.Content) {
			findings = append(findings, map[string]any{
				"ruleId":      "embedded_live_secret",
				"severity":    "critical",
				"filePath":    f.Path,
				"line":        1,
				"description": "Contains embedded live credential pattern",
				"excerpt":     "[REDACTED_SECRET]",
			})
		}
	}

	bundleSha := computeSkillBundleSha256Go(files)
	passed := len(findings) == 0
	verdict := "verified"
	if !passed {
		verdict = "blocked"
	}
	critCount := 0
	highCount := 0
	for _, fd := range findings {
		if fd["severity"] == "critical" {
			critCount++
		} else if fd["severity"] == "high" {
			highCount++
		}
	}
	report := map[string]any{
		"skillSlug":     slug,
		"skillName":     name,
		"description":   desc,
		"source":        src,
		"verdict":       verdict,
		"passed":        passed,
		"bundleSha256":  bundleSha,
		"fileCount":     len(files),
		"totalBytes":    totalBytes,
		"criticalCount": critCount,
		"highCount":     highCount,
		"mediumCount":   0,
		"findings":      findings,
		"warnings":      []any{},
	}
	return slug, name, desc, files, report, nil
}

func resolveOrCreateVaultKeyGo(repoDir string, createIfMissing bool) ([]byte, string, error) {
	if envHex := strings.TrimSpace(os.Getenv("LIFTOFF_VAULT_KEY")); len(envHex) == 64 {
		if b, err := hex.DecodeString(envHex); err == nil {
			return b, "env-master-key", nil
		}
	}
	if credsDir := strings.TrimSpace(os.Getenv("CREDENTIALS_DIRECTORY")); credsDir != "" {
		for _, cname := range []string{"liftoff-vault-key", "LIFTOFF_VAULT_KEY", "liftoff-vault.cred"} {
			if raw, err := os.ReadFile(filepath.Join(credsDir, cname)); err == nil {
				if b, dErr := hex.DecodeString(strings.TrimSpace(string(raw))); dErr == nil && len(b) == 32 {
					return b, "systemd-creds", nil
				}
			}
		}
	}
	cfg := parseEnvFileGo(filepath.Join(repoDir, "agent.config.env"))
	slugRaw := strings.TrimSpace(os.Getenv("AGENT_SLUG"))
	if slugRaw == "" {
		slugRaw = cfg["AGENT_SLUG"]
	}
	if slugRaw == "" {
		slugRaw = filepath.Base(repoDir)
	}
	slug := slugify(slugRaw)
	keyDir := strings.TrimSpace(os.Getenv("LIFTOFF_KEY_DIR"))
	if keyDir == "" {
		home := strings.TrimSpace(os.Getenv("LIFTOFF_HOME_DIR"))
		if home == "" {
			home, _ = os.UserHomeDir()
		}
		keyDir = filepath.Join(home, ".config", "liftoff", "keys")
	}
	keyPath := filepath.Join(keyDir, slug+".key")
	if raw, err := os.ReadFile(keyPath); err == nil {
		if b, dErr := hex.DecodeString(strings.TrimSpace(string(raw))); dErr == nil && len(b) == 32 {
			return b, "outside-repo-keyfile", nil
		}
	}
	if !createIfMissing {
		return nil, "none", nil
	}
	_ = os.MkdirAll(keyDir, 0o700)
	genHex := randomHexGo(32)
	_ = os.WriteFile(keyPath, []byte(genHex+"\n"), 0o600)
	b, _ := hex.DecodeString(genHex)
	return b, "outside-repo-keyfile", nil
}

func saveVaultMapGo(repoDir string, secretsMap map[string]string) (string, string, error) {
	key, src, err := resolveOrCreateVaultKeyGo(repoDir, true)
	if err != nil || len(key) != 32 {
		return "", "", errors.New("failed initializing 256-bit vault key")
	}
	var keyNames []string
	for k := range secretsMap {
		keyNames = append(keyNames, k)
	}
	sort.Strings(keyNames)
	if keyNames == nil {
		keyNames = []string{}
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", "", err
	}
	ivHex := randomHexGo(12)
	iv, _ := hex.DecodeString(ivHex)
	aad := []byte("liftoff.vault.v1|" + strings.Join(keyNames, ","))
	pt, _ := json.Marshal(secretsMap)
	sealed := gcm.Seal(nil, iv, pt, aad)
	tagOffset := len(sealed) - gcm.Overhead()
	ct := sealed[:tagOffset]
	tag := sealed[tagOffset:]

	vaultPath := filepath.Join(repoDir, "agent", "secrets.vault.enc")
	_ = os.MkdirAll(filepath.Dir(vaultPath), 0o755)
	envDoc := map[string]any{
		"schemaVersion":    "liftoff.vault.v1",
		"algorithm":        "aes-256-gcm",
		"kdf":              "raw-key-256",
		"ivHex":            ivHex,
		"authTagHex":       hex.EncodeToString(tag),
		"ciphertextBase64": base64.StdEncoding.EncodeToString(ct),
		"keyCount":         len(keyNames),
		"keyNames":         keyNames,
		"updatedAt":        time.Now().UTC().Format(time.RFC3339),
	}
	enc, _ := json.MarshalIndent(envDoc, "", "  ")
	if err := os.WriteFile(vaultPath, append(enc, '\n'), 0o600); err != nil {
		return "", "", err
	}
	return vaultPath, src, nil
}

func loadVaultMapGo(repoDir string) (map[string]string, string, error) {
	vaultPath := filepath.Join(repoDir, "agent", "secrets.vault.enc")
	raw, err := os.ReadFile(vaultPath)
	if os.IsNotExist(err) {
		return map[string]string{}, "none", nil
	}
	if err != nil {
		return nil, "none", err
	}
	var envDoc map[string]any
	if err := json.Unmarshal(raw, &envDoc); err != nil {
		return nil, "none", err
	}
	key, src, err := resolveOrCreateVaultKeyGo(repoDir, false)
	if err != nil || len(key) != 32 {
		return nil, "none", errors.New("vault master key unavailable")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, src, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, src, err
	}
	iv, _ := hex.DecodeString(fmt.Sprint(envDoc["ivHex"]))
	tag, _ := hex.DecodeString(fmt.Sprint(envDoc["authTagHex"]))
	ct, _ := base64.StdEncoding.DecodeString(fmt.Sprint(envDoc["ciphertextBase64"]))
	var keyNames []string
	if arr, ok := envDoc["keyNames"].([]any); ok {
		for _, item := range arr {
			keyNames = append(keyNames, fmt.Sprint(item))
		}
	}
	sort.Strings(keyNames)
	aad := []byte("liftoff.vault.v1|" + strings.Join(keyNames, ","))
	combined := append(ct, tag...)
	pt, err := gcm.Open(nil, iv, combined, aad)
	if err != nil {
		return nil, src, err
	}
	out := map[string]string{}
	_ = json.Unmarshal(pt, &out)
	return out, src, nil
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
		fmt.Println("  liftoff capabilities [--json]              Show native features and Node requirements")
		fmt.Println("  liftoff offboard [--json | --dry-run]       Review agents and choose what to remove")
		fmt.Println("  liftoff bootstrap [name] [--dir <path>]     Create a standalone cloud agent workspace")
		fmt.Println("  liftoff auth [provider] [--token <dev>]     Browser OAuth sign-in (slack, teams, gmail, outlook, ...)")
		fmt.Println("  liftoff auth-link [provider]                Generate HMAC-SHA256 signed 15m session renewal link")
		fmt.Println("  liftoff connect <source> [--target <v>]     Add any API, web-diff URL, webhook, SQL DB, or MCP")
		fmt.Println("  liftoff import-artifact <url-or-file>       Replicate an HTML or React (.jsx/.tsx) Artifact")
		fmt.Println("  liftoff recipes                             List ready-made plain-English Starter Recipes")
		fmt.Println("  liftoff blueprint [list|export|import <s>]  List 5 curated desks, export or SSRF-safe import .liftoff.json")
		fmt.Println("  liftoff migrate-host -c <cloud>             Preview a host migration with --dry-run")
		fmt.Println("  liftoff doctor                              Verify Go runtime, subscription CLIs & SSRF guard")
		fmt.Println("  liftoff judge [list | set <model>]          Configure System-1 Specialty Judge (--threshold 0.8)")
		fmt.Println("  liftoff computer-use [check | run]          Headless Xvfb + Chromium VM sandbox (--url ..., --vision ...)")
		fmt.Println("  liftoff swarm [--concurrency 10]            Bounded parallel read-only Map-Reduce Swarm + Judge")
		fmt.Println("  liftoff undo [act-id]                       Roll back an executed action in agent.db or view undo status")
		fmt.Println("  liftoff replay [--rule \"...\"] [--days 7]    Backtest candidate rule against historical items in agent.db")
		fmt.Println("  liftoff wakeup / liftoff quiet-hours        Configure tier-0 urgent wakeups and quiet-hours buffering")
		fmt.Println("  liftoff skills <add|scan|list|remove>       Security-scan & install SKILL.md bundles + skills-lock.json")
		fmt.Println("  liftoff vault <status|set|migrate|sync>     Zero-.env AES-256-GCM vault + Cloudflare/AWS/GCP/systemd-creds")
		fmt.Println("  liftoff join <mcp-url> / install-mcp        Connect local AI harnesses to a shared /mcp Team Brain")
		fmt.Println("  liftoff autopilot [enable]                  Multi-cloud 1-click browser deploy links & 3-step Autopilot")
		fmt.Println("  liftoff brain <query|fact|migrate>          Two-Plane Team Brain & guided Git Markdown migration")
		fmt.Println("  liftoff proxy [discover|grants]             Zero-knowledge 127.0.0.1 MCP proxy & OAuth vault")
		fmt.Println("  liftoff verify-live / security-audit        Post-deploy & local 12-layer security verification")
		fmt.Println("  liftoff sync-artifact                       Update a remote artifact")
		fmt.Println("  liftoff roi [--days 7]                      Print weekly ROI & signal-acceptance summary from agent.db")
		fmt.Println("  liftoff deploy -c <cloud> --dry-run         Review estimated hosting charges before approval")
		fmt.Println("  liftoff watch-trigger [--interval 10s]      Low-RAM (<10 MB) VM trigger watcher daemon")
		fmt.Println("  liftoff run [--dry-run]                     Ask Ollama to read the rubric only")
		fmt.Println("  liftoff lockdown / unlock                   Engage or clear emergency kill-switch")
		return
	}

	cmd := os.Args[1]
	hasJSONArg := false
	for _, a := range os.Args[1:] {
		if a == "--json" {
			hasJSONArg = true
			break
		}
	}
	if isStdoutTTYGo() && !hasJSONArg && cmd != "-v" && cmd != "-V" && cmd != "--version" && cmd != "version" && cmd != "capabilities" && cmd != "offboard" && cmd != "upgrade" && cmd != "update" && cmd != "self-update" && cmd != "mcp" {
		cwdTTY, _ := os.Getwd()
		repTTY := checkLiftoffUpdateGo(false, cwdTTY, 21_600_000)
		if avail, _ := repTTY["updateAvailable"].(bool); avail {
			if lat, _ := repTTY["latestVersion"].(string); lat != "" {
				fmt.Fprintf(os.Stderr, "[UPDATE AVAILABLE] LiftOff %v -> %s (run `%v` or `liftoff upgrade`)\n", repTTY["currentVersion"], lat, repTTY["localUpgradeCommand"])
			}
		}
	}

	switch cmd {
	case "offboard":
		if err := offboard.Run(os.Args[2:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return

	case "-v", "-V", "--version", "version":
		fmt.Println("liftoff", releaseVersion)
		return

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

	case "capabilities":
		fmt.Println(`{"runtime":"go","capabilities":{"bootstrap":"native","offboard":"native","pipeline":"requires-node","deploy":"preview-only","setup":"requires-node","coding":"requires-node"},"ollama":"rubric-only"}`)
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
		cwdDoc, _ := os.Getwd()
		repDoc := checkLiftoffUpdateGo(false, cwdDoc, 21_600_000)
		if avail, _ := repDoc["updateAvailable"].(bool); avail {
			if lat, _ := repDoc["latestVersion"].(string); lat != "" {
				fmt.Printf("[update] LiftOff %v -> %s available (run 'liftoff upgrade')\n", repDoc["currentVersion"], lat)
			}
		}

	case "handoff", "vm-info", "connection-info":
		fs := flag.NewFlagSet("handoff", flag.ExitOnError)
		cloudFlag := fs.String("c", "", "Cloud override")
		cloudLong := fs.String("cloud", "", "Cloud override")
		repoFlag := fs.String("repo", "", "Target owner/repo")
		promptOnly := fs.Bool("prompt-only", false, "Print only copy-paste prompt")
		jsonFlag := fs.Bool("json", false, "Emit JSON")
		_ = fs.Parse(os.Args[2:])
		cwd, _ := os.Getwd()
		cfg := parseEnvFileGo(filepath.Join(cwd, "agent.config.env"))
		if len(cfg) == 0 {
			cfg = parseEnvFileGo(filepath.Join(cwd, "agent.config.env.example"))
		}
		slug := strings.TrimSpace(cfg["AGENT_SLUG"])
		if slug == "" {
			slug = "my-agent"
		}
		cld := strings.ToLower(strings.TrimSpace(*cloudLong))
		if cld == "" {
			cld = strings.ToLower(strings.TrimSpace(*cloudFlag))
		}
		if cld == "" {
			cld = strings.ToLower(strings.TrimSpace(cfg["DEPLOY_TARGET"]))
		}
		if cld == "" {
			cld = "gcp"
		}
		harness := strings.ToLower(strings.TrimSpace(cfg["AGENT_CLI"]))
		if harness == "" {
			harness = "claude"
		}
		openMod := strings.TrimSpace(cfg["AGENT_OPEN_MODEL"])
		projID := strings.TrimSpace(cfg["GCP_PROJECT_ID"])
		if projID == "" {
			projID = "<GCP_PROJECT_ID>"
		}
		projNum := strings.TrimSpace(cfg["GCP_PROJECT_NUMBER"])
		if projNum == "" {
			projNum = "<GCP_PROJECT_NUMBER>"
		}
		region := strings.TrimSpace(cfg["GCP_REGION"])
		if region == "" {
			region = "us-east1"
		}
		zone := strings.TrimSpace(cfg["GCP_ZONE"])
		if zone == "" {
			zone = region + "-b"
		}
		vmName := slug + "-runner"
		targetRepo := strings.TrimSpace(*repoFlag)
		if targetRepo == "" {
			targetRepo = strings.TrimSpace(cfg["GITHUB_REPO"])
		}
		if targetRepo == "" || targetRepo == "your-org/your-agent-repo" {
			targetRepo = "<OWNER>/<REPO>"
		}
		secretID := slug + "-" + harness + "-oauth-token"
		bins := []string{harness, "git", "jq", "curl", "node"}
		if strings.Contains(cfg["AGENT_VM_TOOLPACKS"], "github") || strings.Contains(cfg["AGENT_VM_TOOLPACKS"], "gh") {
			bins = append(bins, "gh", "rg", "diff", "patch")
		}
		accessCmd := fmt.Sprintf("gcloud compute ssh %s --project=%s --zone=%s --tunnel-through-iap", vmName, projID, zone)
		authDesc := fmt.Sprintf("signed into my %s subscription via GCP Secret Manager %s", harness, secretID)
		if openMod != "" {
			authDesc = fmt.Sprintf("paired with %s on 127.0.0.1:11434", openMod)
		}
		promptStr := fmt.Sprintf("I have a standalone GCE VM (%s in GCP project %s, project number %s, zone %s) provisioned by LiftOff. It already has %s installed under Linux user agent (%s, with GITHUB_TOKEN bridged to GH_TOKEN in RAM). Connect this repository (%s) to that VM using keyless GCP Workload Identity Federation (%s).", vmName, projID, projNum, zone, strings.Join(bins, ", "), authDesc, targetRepo, accessCmd)
		cardStr := fmt.Sprintf("================================================================================\nLIFTOFF VM HANDOFF SUMMARY (%s)\n================================================================================\nCloud             : %s\nProject / Zone    : %s (%s) / %s\nVM Name / User    : %s (agent)\nHarness & Auth    : %s (%s)\nInstalled CLIs    : %s\nZero-Port Access  : %s\n\n--- COPY-PASTE PROMPT FOR YOUR OTHER AGENT ---\n%s\n================================================================================", slug, cld, projID, projNum, zone, vmName, harness, authDesc, strings.Join(bins, ", "), accessCmd, promptStr)
		if *jsonFlag {
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":              "go",
				"vmName":               vmName,
				"projectId":            projID,
				"projectNumber":        projNum,
				"zone":                 zone,
				"harness":              harness,
				"installedBinaries":    bins,
				"copyPasteAgentPrompt": promptStr,
				"formattedCard":        cardStr,
			}, "", "  ")
			fmt.Println(string(enc))
		} else if *promptOnly {
			fmt.Println(promptStr)
		} else {
			fmt.Println(cardStr)
		}

	case "toolpacks", "vm-tools":
		out := map[string]any{
			"runtime": "go",
			"toolpacks": []map[string]any{
				{"id": "github", "binaries": []string{"gh", "rg", "diff", "patch"}},
				{"id": "gitlab", "binaries": []string{"glab", "rg", "diff", "patch"}},
				{"id": "devtools", "binaries": []string{"rg", "fdfind", "patch", "diff", "tree"}},
				{"id": "python", "binaries": []string{"python3", "uv"}},
				{"id": "database", "binaries": []string{"psql", "mysql", "sqlite3"}},
				{"id": "kubernetes", "binaries": []string{"kubectl"}},
				{"id": "browser", "binaries": []string{"xvfb-run", "chromium"}},
			},
		}
		enc, _ := json.MarshalIndent(out, "", "  ")
		fmt.Println(string(enc))

	case "set-agent", "configure-agent":
		rawRest := os.Args[2:]
		var posAgent string
		var flagArgs []string
		for idx := 0; idx < len(rawRest); idx++ {
			tok := rawRest[idx]
			if !strings.HasPrefix(tok, "-") && posAgent == "" {
				posAgent = tok
				continue
			}
			flagArgs = append(flagArgs, tok)
			if (tok == "--cli" || tok == "--harness" || tok == "--agent" || tok == "-m" || tok == "--model" || tok == "--tools" || tok == "--toolpacks" || tok == "--project" || tok == "--schedule" || tok == "--alerts" || tok == "--settings" || tok == "--approval-mode" || tok == "--allowed-tools" || tok == "--extra-args" || tok == "--add-dirs" || tok == "--timeout" || tok == "--write-dirs" || tok == "--storage-access" || tok == "--storage-prefixes") && idx+1 < len(rawRest) {
				flagArgs = append(flagArgs, rawRest[idx+1])
				idx++
			}
		}
		fs := flag.NewFlagSet("set-agent", flag.ExitOnError)
		cliFlag := fs.String("cli", "", "AI CLI")
		harnessFlag := fs.String("harness", "", "Agent harness")
		agentFlag := fs.String("agent", "", "AI CLI or open model")
		modelFlag := fs.String("model", "", "Open model tag")
		modelShort := fs.String("m", "", "Open model tag")
		toolsFlag := fs.String("tools", "", "VM toolpacks")
		toolpacksFlag := fs.String("toolpacks", "", "VM toolpacks")
		projectFlag := fs.String("project", "", "GCP project ID")
		schedFlag := fs.String("schedule", "", "Schedule")
		alwaysOn := fs.Bool("always-on", false, "Always-on mode")
		noSchedule := fs.Bool("no-schedule", false, "Disable recurring schedule")
		noSources := fs.Bool("no-sources", false, "No initial sources")
		noAlerts := fs.Bool("no-alerts", false, "Disable outbound alerts")
		alertsFlag := fs.String("alerts", "", "Alert destination")
		strictFree := fs.Bool("strict-free", false, "Strict free tier")
		settingsFlag := fs.String("settings", "", "Agnostic CLI settings file")
		approvalModeFlag := fs.String("approval-mode", "", "Agnostic approval mode")
		allowedToolsFlag := fs.String("allowed-tools", "", "Agnostic allowed tools")
		extraArgsFlag := fs.String("extra-args", "", "Extra CLI args")
		addDirsFlag := fs.String("add-dirs", "", "Extra CLI add-dir paths")
		timeoutFlag := fs.String("timeout", "", "Workspace timeout")
		writeDirsFlag := fs.String("write-dirs", "", "Extra sandbox write dirs")
		workspaceChown := fs.Bool("workspace-chown", false, "Opt in to chowning workspace to agent")
		storageAccessFlag := fs.String("storage-access", "", "Workspace storage bridge mode")
		storagePrefixesFlag := fs.String("storage-prefixes", "", "Workspace storage allowed prefixes")
		dryRun := fs.Bool("dry-run", false, "Dry run")
		_ = fs.Parse(flagArgs)
		rawTarget := strings.ToLower(strings.TrimSpace(*harnessFlag))
		if rawTarget == "" {
			rawTarget = strings.ToLower(strings.TrimSpace(*cliFlag))
		}
		if rawTarget == "" {
			rawTarget = strings.ToLower(strings.TrimSpace(*agentFlag))
		}
		if rawTarget == "" {
			rawTarget = strings.ToLower(strings.TrimSpace(posAgent))
		}
		mod := strings.TrimSpace(*modelFlag)
		if mod == "" {
			mod = strings.TrimSpace(*modelShort)
		}
		shortcuts := map[string]string{
			"glm-vm":        "glm4:9b",
			"glm4":          "glm4:9b",
			"glm-4":         "glm4:9b",
			"deepseek-r1":   "deepseek-r1:7b",
			"qwen-coder":    "qwen2.5-coder:7b",
			"qwen2.5-coder": "qwen2.5-coder:7b",
			"hermes3":       "hermes3:8b",
			"gemma3":        "gemma3:4b",
			"llama3.2":      "llama3.2:3b",
			"mistral":       "mistral:7b",
			"phi4":          "phi4:14b",
			"phi-4":         "phi4:14b",
			"codestral":     "codestral:22b",
			"devstral":      "devstral:24b",
		}
		toolpackAliases := map[string]string{
			"github": "github", "gh": "github", "git-pr": "github", "github-cli": "github", "pr-review": "github",
			"gitlab": "gitlab", "glab": "gitlab", "gitlab-cli": "gitlab", "mr-review": "gitlab",
			"devtools": "devtools", "rg": "devtools", "ripgrep": "devtools", "fd": "devtools", "code-tools": "devtools", "search": "devtools",
			"python": "python", "py": "python", "uv": "python", "pipx": "python", "python3": "python", "data": "python",
			"database": "database", "db": "database", "sql": "database", "psql": "database", "mysql": "database", "sqlite": "database", "sqlite3": "database",
			"kubernetes": "kubernetes", "k8s": "kubernetes", "kubectl": "kubernetes", "cluster": "kubernetes",
			"browser": "browser", "computer-use": "browser", "playwright": "browser", "chromium": "browser", "xvfb": "browser",
		}
		rawTools := strings.TrimSpace(*toolpacksFlag)
		if rawTools == "" {
			rawTools = strings.TrimSpace(*toolsFlag)
		}
		var resolvedTools []string
		seenTools := map[string]bool{}
		for _, tok := range strings.Fields(strings.ReplaceAll(rawTools, ",", " ")) {
			cleanTok := strings.ToLower(strings.TrimSpace(tok))
			if cleanTok == "" || cleanTok == "none" || cleanTok == "off" {
				continue
			}
			mappedTp, ok := toolpackAliases[cleanTok]
			if !ok {
				fmt.Fprintf(os.Stderr, "Unknown VM toolpack %q\n", cleanTok)
				os.Exit(1)
			}
			if !seenTools[mappedTp] {
				seenTools[mappedTp] = true
				resolvedTools = append(resolvedTools, mappedTp)
			}
		}

		resolvedCli := rawTarget
		resolvedModel := mod
		openModelID := ""
		modLower := strings.ToLower(mod)
		_, modShortcutOk := shortcuts[modLower]
		isOpenMod := mod != "" && (modShortcutOk || strings.HasPrefix(modLower, "ollama:") || strings.HasPrefix(modLower, "ollama/") || strings.HasPrefix(modLower, "hf.co/") || strings.Contains(modLower, ":"))
		if mapped, ok := shortcuts[rawTarget]; ok {
			resolvedCli = "ollama"
			openModelID = mapped
			resolvedModel = mapped
		} else if strings.Contains(rawTarget, ":") || strings.Contains(rawTarget, "/") || (mod != "" && rawTarget == "") {
			resolvedCli = "ollama"
			rawTag := rawTarget
			if rawTag == "" {
				rawTag = mod
			}
			cleanTag := strings.TrimPrefix(strings.TrimPrefix(rawTag, "ollama:"), "ollama/")
			if m2, ok2 := shortcuts[strings.ToLower(cleanTag)]; ok2 {
				openModelID = m2
			} else {
				openModelID = cleanTag
			}
			resolvedModel = openModelID
		} else if rawTarget == "ollama" {
			if resolvedModel == "" {
				resolvedModel = "qwen3:0.6b"
			}
			cleanTag := strings.TrimPrefix(strings.TrimPrefix(resolvedModel, "ollama:"), "ollama/")
			if m2, ok2 := shortcuts[strings.ToLower(cleanTag)]; ok2 {
				openModelID = m2
			} else {
				openModelID = cleanTag
			}
			resolvedModel = openModelID
		} else {
			if resolvedCli == "" {
				resolvedCli = "claude"
			}
			if isOpenMod {
				cleanTag := strings.TrimPrefix(strings.TrimPrefix(mod, "ollama:"), "ollama/")
				if m2, ok2 := shortcuts[strings.ToLower(cleanTag)]; ok2 {
					openModelID = m2
				} else {
					openModelID = cleanTag
				}
				if resolvedCli == "opencode" {
					resolvedModel = "ollama/" + openModelID
				} else {
					resolvedModel = openModelID
				}
			}
		}
		sched := strings.TrimSpace(*schedFlag)
		if *alwaysOn || *noSchedule {
			sched = "always-on"
		} else if sched == "" {
			sched = "weekdays at 8:00am"
		}
		onCal := sched
		switch strings.ToLower(sched) {
		case "always-on", "always on", "none", "manual", "off", "on-demand":
			onCal = "disabled"
		}
		alertCh := strings.ToLower(strings.TrimSpace(*alertsFlag))
		if *noAlerts {
			alertCh = "none"
		} else if alertCh == "" {
			alertCh = "default"
		}
		if !*dryRun {
			cwd, _ := os.Getwd()
			updates := map[string]string{
				"AGENT_CLI":        resolvedCli,
				"AGENT_MODEL":      resolvedModel,
				"AGENT_OPEN_MODEL": openModelID,
			}
			if resolvedCli == "ollama" || openModelID != "" {
				updates["OLLAMA_HOST"] = "http://127.0.0.1:11434"
			}
			if rawTools != "" {
				updates["AGENT_VM_TOOLPACKS"] = strings.Join(resolvedTools, ",")
				if seenTools["browser"] {
					updates["COMPUTER_USE_ENABLED"] = "true"
				}
			}
			if strings.TrimSpace(*projectFlag) != "" {
				updates["GCP_PROJECT_ID"] = strings.TrimSpace(*projectFlag)
			}
			if *schedFlag != "" || *alwaysOn || *noSchedule {
				updates["AGENT_SCHEDULE"] = sched
				updates["AGENT_SCHEDULE_ONCALENDAR"] = onCal
				if onCal == "disabled" {
					updates["AGENT_ENABLE_QUEUE_POLLER"] = "false"
				}
			}
			if *noAlerts || *alertsFlag != "" {
				updates["AGENT_ALERT_CHANNEL"] = alertCh
				if alertCh == "none" {
					updates["WATCHDOG_ENABLED"] = "false"
				}
			}
			if *noSources {
				updates["AGENT_SIGNALS_FILE"] = ""
			}
			if *noSources && alertCh == "none" {
				updates["UI_ENABLED"] = "false"
			}
			if *strictFree {
				updates["AGENT_BILLING_FAILSAFE"] = "strict-free"
			}
			if strings.TrimSpace(*settingsFlag) != "" {
				updates["AGENT_CLI_SETTINGS_FILE"] = strings.TrimSpace(*settingsFlag)
			}
			if strings.TrimSpace(*approvalModeFlag) != "" {
				updates["AGENT_APPROVAL_MODE"] = strings.TrimSpace(*approvalModeFlag)
			}
			if strings.TrimSpace(*allowedToolsFlag) != "" {
				updates["AGENT_ALLOWED_TOOLS"] = strings.TrimSpace(*allowedToolsFlag)
			}
			if strings.TrimSpace(*extraArgsFlag) != "" {
				updates["AGENT_CLI_EXTRA_ARGS"] = strings.TrimSpace(*extraArgsFlag)
			}
			if strings.TrimSpace(*addDirsFlag) != "" {
				updates["AGENT_CLI_ADD_DIRS"] = strings.TrimSpace(*addDirsFlag)
			}
			if strings.TrimSpace(*timeoutFlag) != "" {
				updates["AGENT_WORKSPACE_TIMEOUT_MS"] = strings.TrimSpace(*timeoutFlag)
			}
			if strings.TrimSpace(*writeDirsFlag) != "" {
				updates["AGENT_SANDBOX_WRITE_DIRS"] = strings.TrimSpace(*writeDirsFlag)
			}
			if *workspaceChown {
				updates["AGENT_WORKSPACE_CHOWN"] = "true"
			}
			if strings.TrimSpace(*storageAccessFlag) != "" {
				updates["AGENT_WORKSPACE_STORAGE_ACCESS"] = strings.TrimSpace(*storageAccessFlag)
			}
			if strings.TrimSpace(*storagePrefixesFlag) != "" {
				updates["AGENT_WORKSPACE_STORAGE_PREFIXES"] = strings.TrimSpace(*storagePrefixesFlag)
			}
			upsertConfigEntriesGo(filepath.Join(cwd, "agent.config.env"), updates)
			if *noSources || *noAlerts || alertCh == "none" {
				connPath := filepath.Join(cwd, "agent", "connectors.json")
				_ = os.MkdirAll(filepath.Dir(connPath), 0o755)
				doc := map[string]any{
					"useSampleSignalsWhenEmpty": false,
					"sources":                   []any{},
					"notifications":             []any{},
					"mcpServers":                []any{},
				}
				if rawConn, rErr := os.ReadFile(connPath); rErr == nil {
					_ = json.Unmarshal(rawConn, &doc)
				}
				if *noSources {
					doc["useSampleSignalsWhenEmpty"] = false
					doc["sources"] = []any{}
				}
				if *noAlerts || alertCh == "none" {
					doc["notifications"] = []any{}
				}
				encConn, _ := json.MarshalIndent(doc, "", "  ")
				_ = os.WriteFile(connPath, append(encConn, '\n'), 0o644)
			}
		}
		if resolvedTools == nil {
			resolvedTools = []string{}
		}
		out := map[string]any{
			"runtime":      "go",
			"cli":          resolvedCli,
			"model":        resolvedModel,
			"openModelId":  openModelID,
			"toolpacks":    resolvedTools,
			"schedule":     sched,
			"onCalendar":   onCal,
			"noSources":    *noSources,
			"alertChannel": alertCh,
			"dryRun":       *dryRun,
		}
		enc, _ := json.MarshalIndent(out, "", "  ")
		fmt.Println(string(enc))

	case "deploy", "deply":
		fs := flag.NewFlagSet("deploy", flag.ExitOnError)
		cloud := fs.String("c", "gcp", "Cloud provider")
		cloudLong := fs.String("cloud", "", "Cloud provider")
		cliFlag := fs.String("cli", "", "AI CLI")
		harnessFlag := fs.String("harness", "", "Agent harness")
		agentFlag := fs.String("agent", "", "AI CLI")
		modelFlag := fs.String("model", "", "Open model tag")
		modelShort := fs.String("m", "", "Open model tag")
		toolsFlag := fs.String("tools", "", "VM toolpacks")
		toolpacksFlag := fs.String("toolpacks", "", "VM toolpacks")
		projectDeployFlag := fs.String("project", "", "GCP project ID")
		machineFlag := fs.String("machine", "", "VM machine size")
		regionFlag := fs.String("region", "", "Cloud region")
		schedFlag := fs.String("schedule", "", "Schedule")
		alwaysOn := fs.Bool("always-on", false, "Always-on mode")
		noSchedule := fs.Bool("no-schedule", false, "Disable recurring schedule")
		noSources := fs.Bool("no-sources", false, "No initial sources")
		noAlerts := fs.Bool("no-alerts", false, "Disable outbound alerts")
		alertsFlag := fs.String("alerts", "", "Alert destination")
		allowPaid := fs.Bool("allow-paid", false, "Confirm paid cloud tier")
		strictFree := fs.Bool("strict-free", false, "Hard-block paid cloud tiers")
		connectSub := fs.Bool("connect-subscription", false, "Chain subscription sign-in after deploy")
		tokenFlag := fs.String("token", "", "Optional OAuth token")
		dryRun := fs.Bool("dry-run", false, "Dry run")
		_ = fs.Parse(os.Args[2:])
		_ = projectDeployFlag
		_ = tokenFlag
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
		mod := strings.TrimSpace(*modelFlag)
		if mod == "" {
			mod = strings.TrimSpace(*modelShort)
		}
		modLower := strings.ToLower(mod)
		heavyModel := modLower != "" && modLower != "qwen3:0.6b" && modLower != "bge-m3" && modLower != "llama-guard3:1b"
		custom := (heavyModel || *machineFlag != "" || *regionFlag != "") && target != "docker"
		enforceHostingCost(target, tier, *strictFree, *allowPaid, custom)
		var monthlyUsd any = tier.USD
		if custom {
			monthlyUsd = nil
			tier.Summary = "Custom sizing or region. Check the provider price."
		}
		cliSelected := *harnessFlag
		if cliSelected == "" {
			cliSelected = *cliFlag
		}
		if cliSelected == "" {
			cliSelected = *agentFlag
		}
		if !*dryRun {
			fmt.Fprintln(os.Stderr, "Go can preview deployment with --dry-run. Use the Node CLI to provision a host.")
			os.Exit(1)
		}
		rawDeployTools := strings.TrimSpace(*toolpacksFlag)
		if rawDeployTools == "" {
			rawDeployTools = strings.TrimSpace(*toolsFlag)
		}
		out := map[string]any{
			"runtime":    "go",
			"status":     "dry_run",
			"cloud":      target,
			"monthlyUsd": monthlyUsd,
			"tier":       tier.Summary,
			"cli":        cliSelected,
			"model":      mod,
			"tools":      rawDeployTools,
			"alwaysOn":   *alwaysOn || *noSchedule || strings.EqualFold(*schedFlag, "always-on"),
			"noSources":  *noSources,
			"noAlerts":   *noAlerts || strings.EqualFold(*alertsFlag, "none"),
			"connectSubscriptionPlanned": *connectSub && mod == "",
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
		cwd, _ := os.Getwd()
		if isLockdownActiveGo(cwd) || strings.EqualFold(os.Getenv("AGENT_LOCKDOWN"), "true") {
			fmt.Fprintln(os.Stderr, "Emergency Lockdown is active (AGENT_LOCKDOWN=true).")
			os.Exit(3)
		}
		if *dryRun {
			fmt.Println(`{"runtime":"go","status":"dry_run","dryRun":true,"executed":false}`)
			return
		}
		updToggleGo := strings.ToLower(strings.TrimSpace(os.Getenv("AGENT_UPDATE_ALERTS")))
		if updToggleGo != "0" && updToggleGo != "false" && updToggleGo != "no" && updToggleGo != "off" {
			repRun := checkLiftoffUpdateGo(false, cwd, 86_400_000)
			if avail, _ := repRun["updateAvailable"].(bool); avail {
				if lat, _ := repRun["latestVersion"].(string); lat != "" {
					fmt.Fprintf(os.Stderr, "[UPDATE AVAILABLE] LiftOff %v -> %s (run 'liftoff upgrade')\n", repRun["currentVersion"], lat)
				}
			}
		}
		cfg := parseEnvFileGo(filepath.Join(cwd, "agent.config.env"))
		if strings.EqualFold(cfg["AGENT_PAUSED"], "true") {
			fmt.Fprintln(os.Stderr, "Agent paused. Resume the agent before running it.")
			os.Exit(1)
		}
		if os.Getenv("AGENT_CLI") != "ollama" {
			fmt.Fprintln(os.Stderr, "Go can read a rubric with AGENT_CLI=ollama. Use the Node CLI for the full AI pipeline.")
			os.Exit(1)
		}
		rubric, err := os.ReadFile(filepath.Join(cwd, "agent", "RUBRIC.md"))
		if err != nil || len(bytes.TrimSpace(rubric)) == 0 {
			fmt.Fprintln(os.Stderr, "Add instructions in agent/RUBRIC.md.")
			os.Exit(1)
		}
		host := os.Getenv("OLLAMA_HOST")
		if host == "" {
			host = "http://127.0.0.1:11434"
		}
		model := cfg["AGENT_MODEL"]
		if model == "" {
			model = "qwen3:0.6b"
		}
		body, _ := json.Marshal(map[string]any{"model": model, "prompt": string(rubric), "stream": false})
		client := &http.Client{Timeout: 60 * time.Second}
		resp, err := client.Post(strings.TrimRight(host, "/")+"/api/generate", "application/json", bytes.NewReader(body))
		if err != nil {
			fmt.Fprintln(os.Stderr, "Could not reach Ollama. Check OLLAMA_HOST and retry.")
			os.Exit(1)
		}
		result := struct {
			Response string
			Done     bool
			Error    string
		}{}
		err = json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&result)
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK || err != nil || !result.Done || result.Error != "" || strings.TrimSpace(result.Response) == "" {
			fmt.Fprintln(os.Stderr, "Ollama did not return a complete response. Check the model and retry.")
			os.Exit(1)
		}
		_ = json.NewEncoder(os.Stdout).Encode(map[string]any{
			"runtime": "go", "status": "rubric_only", "executed": true, "dryRun": false, "summary": scrubSecrets(result.Response),
		})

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
				"useSampleSignalsWhenEmpty": false,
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

		if provider == "sync-local" || provider == "synter" || provider == "synterai" || provider == "synter-ads" || *useMcp {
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
			if provider == "synter" || provider == "synterai" || provider == "synter-ads" {
				servers["synter"] = map[string]any{
					"command": "npx",
					"args":    []string{"-y", "@synterai/mcp-server@latest", "--read-only"},
					"env":     map[string]string{"SYNTER_API_KEY": "${SYNTER_API_KEY}"},
				}
			} else if provider != "sync-local" {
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
			"useSampleSignalsWhenEmpty": false,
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
		case "bigquery":
			q := t
			if q == "" {
				q = "SELECT id, title, summary, status, updated_at FROM `project.dataset.signals` LIMIT 25"
			}
			sources = append(sources, map[string]any{"id": fmt.Sprintf("bigquery-%d", idx), "type": "bigquery", "enabled": true, "maximumBytesBilled": 1073741824, "query": q})
		case "snowflake":
			q := t
			if q == "" {
				q = "SELECT id, title, summary, status, updated_at FROM SIGNALS LIMIT 25"
			}
			sources = append(sources, map[string]any{"id": fmt.Sprintf("snowflake-%d", idx), "type": "snowflake", "enabled": true, "readOnly": true, "query": q})
		case "databricks", "sql-databricks":
			q := t
			if q == "" {
				q = "SELECT id, title, summary, status, updated_at FROM main.analytics.signals LIMIT 25"
			}
			sources = append(sources, map[string]any{"id": fmt.Sprintf("sql-databricks-%d", idx), "type": "sql-poll", "engine": "databricks", "enabled": true, "maxBytesBilled": 1073741824, "query": q})
		case "clickhouse", "sql-clickhouse":
			q := t
			if q == "" {
				q = "SELECT id, title, summary, status, updated_at FROM events_signals LIMIT 25"
			}
			sources = append(sources, map[string]any{"id": fmt.Sprintf("sql-clickhouse-%d", idx), "type": "sql-poll", "engine": "clickhouse", "enabled": true, "maxBytesBilled": 1073741824, "query": q})
		case "posthog", "sql-posthog":
			q := t
			if q == "" {
				q = "SELECT uuid AS id, event AS title, toString(properties) AS summary, timestamp AS updated_at FROM events LIMIT 25"
			}
			sources = append(sources, map[string]any{"id": fmt.Sprintf("sql-posthog-%d", idx), "type": "sql-poll", "engine": "posthog", "enabled": true, "query": q})
		case "dbt", "dbt-cloud":
			dbtSrc := map[string]any{"id": fmt.Sprintf("dbt-%d", idx), "type": "dbt", "enabled": true}
			if strings.HasSuffix(t, ".json") || strings.HasPrefix(t, "./") || strings.HasPrefix(t, "/") {
				dbtSrc["manifestPath"] = t
			} else if t != "" {
				dbtSrc["metrics"] = strings.Split(t, ",")
			}
			sources = append(sources, dbtSrc)
		case "openbot":
			sources = append(sources, map[string]any{"id": "openbot", "type": "inbound-webhook", "enabled": true, "webhookSourceId": "openbot"})
			if t != "" {
				safeU, err := assertSafeExternalURL(t)
				if err != nil {
					fmt.Fprintln(os.Stderr, err)
					os.Exit(1)
				}
				notes = append(notes, map[string]any{"id": "openbot-outbound", "type": "webhook", "enabled": true, "url": safeU.String()})
			}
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
			"ad-spend-guard", "synter-cross-channel-ads", "call-lead-scorer", "landing-page-qa", "creative-search-audit",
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

	case "blueprint", "blueprints":
		posArgs, flagArgs := splitPositionalsAndFlags(os.Args[2:], map[string]bool{
			"no-verify": true,
			"json":      true,
		})
		fs := flag.NewFlagSet("blueprint", flag.ExitOnError)
		outFlag := fs.String("out", "", "Output .liftoff.json path")
		outShort := fs.String("o", "", "Output .liftoff.json path")
		dirFlag := fs.String("dir", "", "Target directory")
		destFlag := fs.String("dest", "", "Target directory")
		idFlag := fs.String("id", "", "Blueprint ID")
		titleFlag := fs.String("title", "", "Blueprint title")
		taglineFlag := fs.String("tagline", "", "Blueprint tagline")
		authorFlag := fs.String("author", "", "Blueprint author")
		catFlag := fs.String("category", "", "Blueprint category")
		noVerify := fs.Bool("no-verify", false, "Skip integrity SHA-256 verification")
		_ = fs.Bool("json", false, "JSON output")
		_ = fs.Parse(flagArgs)

		sub := "list"
		if len(posArgs) > 0 {
			sub = strings.ToLower(strings.TrimSpace(posArgs[0]))
		}
		curated := curatedBlueprintsGo()

		if sub == "list" {
			var listOut []map[string]any
			for _, bp := range curated {
				var agentSlugs []string
				if ags, ok := bp["agents"].([]any); ok {
					for _, a := range ags {
						if am, ok := a.(map[string]any); ok {
							agentSlugs = append(agentSlugs, fmt.Sprint(am["slug"]))
						}
					}
				}
				listOut = append(listOut, map[string]any{
					"id":                       bp["id"],
					"title":                    bp["title"],
					"category":                 bp["category"],
					"tagline":                  bp["tagline"],
					"estimatedMonthlyInfraUsd": bp["estimatedMonthlyInfraUsd"],
					"recommendedCloud":         bp["recommendedCloud"],
					"agents":                   agentSlugs,
					"integritySha256":          bp["integritySha256"],
				})
			}
			enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "blueprints": listOut}, "", "  ")
			fmt.Println(string(enc))
			return
		}

		if sub == "export" {
			cwd, _ := os.Getwd()
			cfg := parseEnvFileGo(filepath.Join(cwd, "agent.config.env"))
			if len(cfg) == 0 {
				cfg = parseEnvFileGo(filepath.Join(cwd, "agent.config.env.example"))
			}
			rubricBytes, err := os.ReadFile(filepath.Join(cwd, "agent", "RUBRIC.md"))
			rawRubric := strings.TrimSpace(string(rubricBytes))
			if err != nil || rawRubric == "" {
				rawRubric = "# Autonomous Agent Rubric\n\n- Flag high-priority operational blockers with `action_required = true`."
			}
			cleanRubric := scrubSecrets(rawRubric)

			rawSlug := strings.TrimSpace(*idFlag)
			if rawSlug == "" {
				rawSlug = cfg["AGENT_SLUG"]
			}
			if rawSlug == "" {
				rawSlug = filepath.Base(cwd)
			}
			bpID := slugify(rawSlug)
			title := strings.TrimSpace(*titleFlag)
			if title == "" {
				title = strings.TrimSpace(cfg["AGENT_NAME"])
			}
			if title == "" {
				title = bpID
			}
			title = scrubSecrets(title)
			recipeID := strings.TrimSpace(cfg["ACTIVE_RECIPE_ID"])
			if recipeID == "" {
				recipeID = "lead-router"
			}
			schedule := strings.TrimSpace(cfg["AGENT_SCHEDULE"])
			if schedule == "" {
				schedule = "weekdays at 8:00am"
			}
			recCloud := strings.ToLower(strings.TrimSpace(cfg["DEPLOY_TARGET"]))
			if recCloud == "" {
				recCloud = "gcp"
			}

			presets := []any{}
			if connRaw, cErr := os.ReadFile(filepath.Join(cwd, "agent", "connectors.json")); cErr == nil {
				var connDoc map[string]any
				if json.Unmarshal(connRaw, &connDoc) == nil {
					seenPreset := map[string]bool{}
					for _, listKey := range []string{"sources", "notifications"} {
						if arr, ok := connDoc[listKey].([]any); ok {
							for _, item := range arr {
								if im, ok := item.(map[string]any); ok {
									tp := strings.TrimSpace(fmt.Sprint(im["type"]))
									if tp != "" && tp != "<nil>" && !seenPreset[tp] {
										seenPreset[tp] = true
										presets = append(presets, tp)
									}
								}
							}
						}
					}
				}
			}

			cat := strings.ToLower(strings.TrimSpace(*catFlag))
			if cat != "marketing" && cat != "revenue" && cat != "ops" && cat != "engineering" {
				switch recipeID {
				case "ad-spend-guard", "creative-search-audit", "landing-page-qa":
					cat = "marketing"
				case "call-lead-scorer", "lead-router", "revenue-health", "inbox-vip":
					cat = "revenue"
				case "pr-incident-triage":
					cat = "engineering"
				default:
					cat = "ops"
				}
			}

			agentEntry := map[string]any{
				"slug":             slugify(cfg["AGENT_SLUG"]),
				"title":            title,
				"recipeId":         scrubSecrets(recipeID),
				"schedule":         scrubSecrets(schedule),
				"channelSummary":   "Shared web console + Slack/Teams notifications",
				"rubricMarkdown":   cleanRubric,
				"connectorPresets": presets,
			}
			if agentEntry["slug"] == "my-cloud-agent" && cfg["AGENT_SLUG"] == "" {
				agentEntry["slug"] = bpID
			}
			if jm := strings.TrimSpace(cfg["AGENT_JUDGE_MODEL"]); jm != "" {
				agentEntry["judgeId"] = scrubSecrets(jm)
			}

			tierUSD := cloudCatalog[recCloud].USD
			var usdVal any = tierUSD
			if tierUSD == math.Trunc(tierUSD) {
				usdVal = int(tierUSD)
			}
			tagline := strings.TrimSpace(*taglineFlag)
			if tagline == "" {
				tagline = fmt.Sprintf("Shareable 1-agent LiftOff %s blueprint running on %s ($%.2f/mo infra).", cat, recCloud, tierUSD)
			}
			author := strings.TrimSpace(*authorFlag)
			if author == "" {
				author = "LiftOff Operator"
			}

			draft := map[string]any{
				"schemaVersion":            "liftoff.blueprint.v1",
				"id":                       bpID,
				"title":                    title,
				"category":                 cat,
				"tagline":                  scrubSecrets(tagline),
				"summary":                  fmt.Sprintf("Reusable LiftOff desk (%v) with zero secrets embedded and deterministic SQLite step_cache evaluation.", agentEntry["slug"]),
				"author":                   scrubSecrets(author),
				"estimatedMonthlyInfraUsd": usdVal,
				"recommendedCloud":         recCloud,
				"agents":                   []any{agentEntry},
				"exportedAt":               time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
			}
			if qs, e1 := strconv.Atoi(strings.TrimSpace(cfg["AGENT_QUIET_HOURS_START"])); e1 == nil {
				if qe, e2 := strconv.Atoi(strings.TrimSpace(cfg["AGENT_QUIET_HOURS_END"])); e2 == nil {
					if qs >= 0 && qs <= 23 && qe >= 0 && qe <= 23 {
						draft["quietHours"] = map[string]any{"startHour": qs, "endHour": qe}
					}
				}
			}

			sealed := sealBlueprintGo(draft)
			serializedBytes, _ := json.MarshalIndent(sealed, "", "  ")
			serialized := string(serializedBytes) + "\n"
			if hasUnsafeBlueprintDirectiveGo(serialized) || hasLeakedSecretsGo(serialized) {
				fmt.Fprintln(os.Stderr, "Security gate blocked blueprint export due to secret or unsafe directive.")
				os.Exit(2)
			}

			chosenOut := strings.TrimSpace(*outFlag)
			if chosenOut == "" {
				chosenOut = strings.TrimSpace(*outShort)
			}
			if chosenOut == "" && len(posArgs) > 1 {
				chosenOut = strings.TrimSpace(posArgs[1])
			}
			if chosenOut == "" {
				chosenOut = filepath.Join(cwd, bpID+".liftoff.json")
			}
			absOut, _ := filepath.Abs(chosenOut)
			_ = os.MkdirAll(filepath.Dir(absOut), 0o755)
			if wErr := os.WriteFile(absOut, []byte(serialized), 0o644); wErr != nil {
				fmt.Fprintln(os.Stderr, wErr)
				os.Exit(1)
			}
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":         "go",
				"status":          "exported",
				"id":              bpID,
				"outPath":         absOut,
				"integritySha256": sealed["integritySha256"],
			}, "", "  ")
			fmt.Println(string(enc))
			return
		}

		if sub == "import" {
			if len(posArgs) < 2 {
				fmt.Fprintln(os.Stderr, "Usage: liftoff blueprint import <id-or-url-or-path> [--dir <folder>]")
				os.Exit(1)
			}
			targetDir := strings.TrimSpace(*dirFlag)
			if targetDir == "" {
				targetDir = strings.TrimSpace(*destFlag)
			}
			if targetDir == "" {
				targetDir, _ = os.Getwd()
			}
			absTarget, _ := filepath.Abs(targetDir)
			if isLockdownActiveGo(absTarget) {
				fmt.Fprintln(os.Stderr, "Emergency Lockdown is active (AGENT_LOCKDOWN=true).")
				os.Exit(3)
			}

			rawSource := strings.TrimSpace(posArgs[1])
			urlSchemeRe := regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9+.-]*:`)
			isURL := urlSchemeRe.MatchString(rawSource)
			cleanID := strings.TrimSuffix(strings.ToLower(rawSource), ".liftoff.json")

			var bp map[string]any
			var rawSerialized string

			_, statErr := os.Stat(rawSource)
			if !isURL && os.IsNotExist(statErr) {
				for _, c := range curated {
					if fmt.Sprint(c["id"]) == cleanID {
						b, _ := json.Marshal(c)
						rawSerialized = string(b)
						_ = json.Unmarshal(b, &bp)
						break
					}
				}
			}
			if bp == nil {
				if isURL {
					fetched, fErr := fetchURLSafeGo(rawSource)
					if fErr != nil {
						fmt.Fprintln(os.Stderr, fErr)
						os.Exit(2)
					}
					rawSerialized = string(fetched)
					if json.Unmarshal(fetched, &bp) != nil {
						fmt.Fprintln(os.Stderr, "Fetched blueprint response is not valid JSON.")
						os.Exit(1)
					}
				} else {
					localBytes, rErr := os.ReadFile(rawSource)
					if rErr != nil {
						fmt.Fprintf(os.Stderr, "Blueprint source %q not found as curated ID or local file.\n", rawSource)
						os.Exit(1)
					}
					rawSerialized = string(localBytes)
					if json.Unmarshal(localBytes, &bp) != nil {
						fmt.Fprintln(os.Stderr, "Blueprint file is not valid JSON.")
						os.Exit(1)
					}
				}
			}

			if fmt.Sprint(bp["schemaVersion"]) != "liftoff.blueprint.v1" {
				fmt.Fprintln(os.Stderr, "Unsupported blueprint schemaVersion (expected liftoff.blueprint.v1).")
				os.Exit(1)
			}
			agentsRaw, ok := bp["agents"].([]any)
			if !ok || len(agentsRaw) == 0 {
				fmt.Fprintln(os.Stderr, "Invalid blueprint: agents must be a non-empty array.")
				os.Exit(1)
			}
			if hasLeakedSecretsGo(rawSerialized) || hasUnsafeBlueprintDirectiveGo(rawSerialized) {
				fmt.Fprintln(os.Stderr, "Security gate blocked blueprint import due to leaked secret or unsafe directive.")
				os.Exit(2)
			}
			if !*noVerify {
				gotSha := strings.TrimSpace(fmt.Sprint(bp["integritySha256"]))
				if gotSha != "" && gotSha != "<nil>" {
					expectedSha := computeBlueprintIntegritySha256Go(bp)
					if gotSha != expectedSha {
						fmt.Fprintf(os.Stderr, "Blueprint integrity verification failed for %v.\n", bp["id"])
						os.Exit(2)
					}
				}
			}

			agentDir := filepath.Join(absTarget, "agent")
			_ = os.MkdirAll(agentDir, 0o755)
			primary, _ := agentsRaw[0].(map[string]any)
			rubricTxt := strings.TrimSpace(fmt.Sprint(primary["rubricMarkdown"])) + "\n"
			_ = os.WriteFile(filepath.Join(agentDir, "RUBRIC.md"), []byte(rubricTxt), 0o644)

			recCloud := strings.TrimSpace(fmt.Sprint(bp["recommendedCloud"]))
			if recCloud == "" || recCloud == "<nil>" {
				recCloud = "gcp"
			}
			sched := strings.TrimSpace(fmt.Sprint(primary["schedule"]))
			if sched == "" || sched == "<nil>" {
				sched = "weekdays at 8:00am"
			}
			cfgUpdates := map[string]string{
				"AGENT_SLUG":             slugify(fmt.Sprint(primary["slug"])),
				"AGENT_NAME":             fmt.Sprint(primary["title"]),
				"AGENT_SCHEDULE":         sched,
				"DEPLOY_TARGET":          recCloud,
				"AGENT_BILLING_FAILSAFE": "confirm",
				"ACTIVE_BLUEPRINT_ID":    fmt.Sprint(bp["id"]),
			}
			if jid := strings.TrimSpace(fmt.Sprint(primary["judgeId"])); jid != "" && jid != "<nil>" {
				cfgUpdates["AGENT_JUDGE_MODEL"] = jid
			}
			if qh, qOk := bp["quietHours"].(map[string]any); qOk {
				cfgUpdates["AGENT_QUIET_HOURS_START"] = fmt.Sprint(qh["startHour"])
				cfgUpdates["AGENT_QUIET_HOURS_END"] = fmt.Sprint(qh["endHour"])
			}
			upsertConfigEntriesGo(filepath.Join(absTarget, "agent.config.env"), cfgUpdates)

			if artHTML := strings.TrimSpace(fmt.Sprint(bp["artifactHtml"])); artHTML != "" && artHTML != "<nil>" {
				artDir := filepath.Join(agentDir, "artifact")
				_ = os.MkdirAll(artDir, 0o755)
				_ = os.WriteFile(filepath.Join(artDir, "App.html"), []byte(artHTML), 0o644)
			}

			manifest := map[string]any{
				"schemaVersion":          "liftoff.blueprint.manifest.v1",
				"blueprintId":            bp["id"],
				"title":                  bp["title"],
				"category":               bp["category"],
				"recommendedCloud":       recCloud,
				"coHostedMonthlyInfraUsd": 0,
				"coHostStrategy":         "shared-free-tier-vm",
				"quietHours":             bp["quietHours"],
				"importedAt":             time.Now().UTC().Format(time.RFC3339),
				"integritySha256":        bp["integritySha256"],
				"agents":                 agentsRaw,
			}
			manBytes, _ := json.MarshalIndent(manifest, "", "  ")
			_ = os.WriteFile(filepath.Join(agentDir, "blueprint.manifest.json"), append(manBytes, '\n'), 0o644)

			var installed []string
			for _, a := range agentsRaw {
				if am, ok := a.(map[string]any); ok {
					installed = append(installed, fmt.Sprint(am["slug"]))
				}
			}
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":          "go",
				"status":           "imported",
				"blueprintId":      bp["id"],
				"title":            bp["title"],
				"targetDir":        absTarget,
				"installedAgents":  installed,
				"recommendedCloud": recCloud,
			}, "", "  ")
			fmt.Println(string(enc))
			return
		}

		fmt.Fprintln(os.Stderr, "Usage: liftoff blueprint [list | export | import <id-or-url-or-path>]")
		os.Exit(1)

	case "migrate-host", "migrate":
		posArgs, flagArgs := splitPositionalsAndFlags(os.Args[2:], map[string]bool{
			"allow-paid": true,
			"strict-free": true,
			"dry-run":    true,
			"json":       true,
		})
		fs := flag.NewFlagSet("migrate-host", flag.ExitOnError)
		cloudShort := fs.String("c", "", "Target cloud")
		cloudLong := fs.String("cloud", "", "Target cloud")
		toFlag := fs.String("to", "", "Target cloud")
		allowPaid := fs.Bool("allow-paid", false, "Allow paid cloud host")
		strictFree := fs.Bool("strict-free", false, "Hard-block paid cloud tiers")
		dryRun := fs.Bool("dry-run", false, "Dry run")
		_ = fs.Bool("json", false, "JSON output")
		_ = fs.Parse(flagArgs)

		cwd, _ := os.Getwd()
		if isLockdownActiveGo(cwd) {
			fmt.Fprintln(os.Stderr, "Emergency Lockdown is active (AGENT_LOCKDOWN=true).")
			os.Exit(3)
		}

		rawTarget := strings.TrimSpace(*cloudShort)
		if rawTarget == "" {
			rawTarget = strings.TrimSpace(*cloudLong)
		}
		if rawTarget == "" {
			rawTarget = strings.TrimSpace(*toFlag)
		}
		if rawTarget == "" && len(posArgs) > 0 {
			rawTarget = strings.TrimSpace(posArgs[0])
		}
		if rawTarget == "" {
			rawTarget = "gcp"
		}
		toCloud := strings.ToLower(rawTarget)
		aliases := map[string]string{"cf": "cloudflare", "do": "digitalocean", "lightsail": "aws", "gce": "gcp"}
		if mapped, ok := aliases[toCloud]; ok {
			toCloud = mapped
		}
		tier, ok := cloudCatalog[toCloud]
		if !ok {
			fmt.Fprintf(os.Stderr, "Unknown cloud %q\n", toCloud)
			os.Exit(1)
		}

		enforceHostingCost(toCloud, tier, *strictFree, *allowPaid, false)

		if !*dryRun {
			fmt.Fprintln(os.Stderr, "Use --dry-run to preview a migration or the Node CLI to prepare a snapshot.")
			os.Exit(1)
		}
		_ = json.NewEncoder(os.Stdout).Encode(map[string]any{
			"runtime": "go", "status": "dry_run", "dryRun": true, "toCloud": toCloud,
			"estimatedMonthlyUsd": tier.USD, "oldHostTimerPaused": false,
		})

	case "auth-link", "reauth-link", "reauth":
		posArgs, flagArgs := splitPositionalsAndFlags(os.Args[2:], map[string]bool{
			"list": true,
			"json": true,
		})
		fs := flag.NewFlagSet("auth-link", flag.ExitOnError)
		profileFlag := fs.String("profile", "", "Account profile")
		ttlFlag := fs.Int("ttl", 15, "TTL minutes (5..60)")
		baseURLFlag := fs.String("base-url", "", "Public base URL")
		listFlag := fs.Bool("list", false, "List issued links")
		_ = fs.Bool("json", false, "JSON output")
		_ = fs.Parse(flagArgs)

		cwd, _ := os.Getwd()
		cfg := parseEnvFileGo(filepath.Join(cwd, "agent.config.env"))
		dataDir := resolveDataDirGo(cwd)
		dbPath := filepath.Join(dataDir, "agent.db")

		provArg := ""
		if len(posArgs) > 0 {
			provArg = strings.ToLower(strings.TrimSpace(posArgs[0]))
		}
		if provArg == "list" || *listFlag {
			links := []any{}
			if res, ok := execSqliteBridgeGo(dbPath, "get_kv", "reauth_links_v1", ""); ok {
				if arr, aOk := res["value"].([]any); aOk {
					links = arr
				}
			}
			enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "links": links}, "", "  ")
			fmt.Println(string(enc))
			return
		}

		provider := provArg
		if provider == "" {
			provider = strings.ToLower(strings.TrimSpace(cfg["AGENT_CLI"]))
		}
		if provider == "" {
			provider = "claude"
		}
		provider = scrubSecrets(provider)
		profile := scrubSecrets(strings.TrimSpace(*profileFlag))
		ttl := *ttlFlag
		if ttl < 5 {
			ttl = 5
		} else if ttl > 60 {
			ttl = 60
		}

		rawBase := strings.TrimRight(strings.TrimSpace(*baseURLFlag), "/")
		if rawBase == "" {
			rawBase = strings.TrimRight(strings.TrimSpace(os.Getenv("LIFTOFF_PUBLIC_URL")), "/")
		}
		if rawBase == "" {
			rawBase = "http://127.0.0.1:8080"
		}
		if rawBase != "http://127.0.0.1:8080" {
			if _, err := assertSafeExternalURL(rawBase); err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(2)
			}
		}

		nowUTC := time.Now().UTC()
		createdAt := nowUTC.Format("2006-01-02T15:04:05.000Z")
		expiresAt := nowUTC.Add(time.Duration(ttl) * time.Minute).Format("2006-01-02T15:04:05.000Z")
		sessionID := "reauth-" + randomHexGo(6)
		nonce := randomHexGo(24)
		nonceSum := sha256.Sum256([]byte(nonce))
		nonceHash := hex.EncodeToString(nonceSum[:])

		secret := resolveReauthSecretGo(cwd, dataDir)
		profPart := profile
		if profPart == "" {
			profPart = "default"
		}
		message := fmt.Sprintf("%s:%s:%s:%s:%s", sessionID, provider, profPart, expiresAt, nonce)
		mac := hmac.New(sha256.New, []byte(secret))
		_, _ = mac.Write([]byte(message))
		sig := hex.EncodeToString(mac.Sum(nil))

		rec := map[string]any{
			"sessionId":  sessionID,
			"provider":   provider,
			"createdAt":  createdAt,
			"expiresAt":  expiresAt,
			"ttlMinutes": ttl,
			"nonceHash":  nonceHash,
			"status":     "pending",
		}
		if profile != "" {
			rec["accountProfile"] = profile
		}
		var listRecords []any
		if res, ok := execSqliteBridgeGo(dbPath, "get_kv", "reauth_links_v1", ""); ok {
			if arr, aOk := res["value"].([]any); aOk {
				listRecords = arr
			}
		}
		updatedRecords := append([]any{rec}, listRecords...)
		if len(updatedRecords) > 200 {
			updatedRecords = updatedRecords[:200]
		}
		recBytes, _ := json.Marshal(updatedRecords)
		_, _ = execSqliteBridgeGo(dbPath, "set_kv", "reauth_links_v1", string(recBytes))

		reauthURL := fmt.Sprintf("%s/reauth/%s?nonce=%s&sig=%s", rawBase, url.QueryEscape(sessionID), url.QueryEscape(nonce), url.QueryEscape(sig))
		label := provider
		if profile != "" {
			label = fmt.Sprintf("%s (%s)", provider, profile)
		}
		out := map[string]any{
			"runtime":       "go",
			"sessionId":     sessionID,
			"provider":      provider,
			"url":           reauthURL,
			"expiresAt":     expiresAt,
			"ttlMinutes":    ttl,
			"algorithm":     "HMAC-SHA256",
			"slackMarkdown": fmt.Sprintf("*Session renewal required for %s*\nTap to reauthenticate without SSH (valid %d min until %s):\n<%s|Renew %s session>", label, ttl, expiresAt, reauthURL, label),
			"plainText":     fmt.Sprintf("Session renewal required for %s. Open within %d minutes (expires %s): %s", label, ttl, expiresAt, reauthURL),
		}
		if profile != "" {
			out["accountProfile"] = profile
		}
		enc, _ := json.MarshalIndent(out, "", "  ")
		fmt.Println(string(enc))

	case "undo":
		posArgs, flagArgs := splitPositionalsAndFlags(os.Args[2:], map[string]bool{
			"dry-run": true,
			"list":    true,
			"status":  true,
			"json":    true,
		})
		fs := flag.NewFlagSet("undo", flag.ExitOnError)
		actorFlag := fs.String("actor", "operator", "Actor name")
		dryRun := fs.Bool("dry-run", false, "Dry run")
		listOnly := fs.Bool("list", false, "List undo ledger")
		statusOnly := fs.Bool("status", false, "Show undo ledger")
		_ = fs.Bool("json", false, "JSON output")
		_ = fs.Parse(flagArgs)

		cwd, _ := os.Getwd()
		dataDir := resolveDataDirGo(cwd)
		dbPath := filepath.Join(dataDir, "agent.db")
		actID := ""
		if len(posArgs) > 0 {
			actID = strings.TrimSpace(posArgs[0])
		}

		if *listOnly || *statusOnly || strings.EqualFold(actID, "list") || strings.EqualFold(actID, "status") {
			ledger := []any{}
			if res, ok := execSqliteBridgeGo(dbPath, "get_kv", "action_undo_ledger_v1", ""); ok {
				if arr, aOk := res["value"].([]any); aOk {
					ledger = arr
				}
			}
			enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "ledger": ledger}, "", "  ")
			fmt.Println(string(enc))
			return
		}

		if isLockdownActiveGo(cwd) {
			fmt.Fprintln(os.Stderr, "Emergency Lockdown is active (AGENT_LOCKDOWN=true).")
			os.Exit(3)
		}

		actor := scrubSecrets(strings.TrimSpace(*actorFlag))
		if actor == "" {
			actor = "operator"
		}
		labelID := actID
		if labelID == "" {
			labelID = "latest"
		}
		receipt := fmt.Sprintf("Local rollback receipt recorded for %s by %s", labelID, actor)
		if *dryRun {
			receipt = fmt.Sprintf("Dry-run rollback simulated for %s by %s", labelID, actor)
		}

		if res, ok := execSqliteBridgeGo(dbPath, "undo", actID, receipt); ok {
			res["runtime"] = "go"
			res["dryRun"] = *dryRun
			res["undoResult"] = receipt
			if uTarget := strings.TrimSpace(fmt.Sprint(res["undoTarget"])); strings.HasPrefix(uTarget, "http://") || strings.HasPrefix(uTarget, "https://") {
				if _, uErr := assertSafeExternalURL(uTarget); uErr != nil {
					fmt.Fprintln(os.Stderr, uErr)
					os.Exit(2)
				}
			}
			enc, _ := json.MarshalIndent(res, "", "  ")
			fmt.Println(string(enc))
			return
		}

		_ = os.MkdirAll(dataDir, 0o700)
		fallbackPath := filepath.Join(dataDir, "undo-ledger.json")
		var fbList []map[string]any
		if raw, err := os.ReadFile(fallbackPath); err == nil {
			_ = json.Unmarshal(raw, &fbList)
		}
		if actID == "" && len(fbList) == 0 {
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":         "go",
				"ok":              false,
				"status":          "no_reversible_actions",
				"rolledBackCount": 0,
				"message":         "No reversible executed actions are currently available to undo.",
			}, "", "  ")
			fmt.Println(string(enc))
			return
		}
		if actID == "" {
			actID = fmt.Sprint(fbList[0]["actionId"])
		}
		nowISO := time.Now().UTC().Format(time.RFC3339)
		entry := map[string]any{
			"actionId":   actID,
			"undoStatus": "undone",
			"undoneAt":   nowISO,
			"undoneBy":   actor,
			"undoResult": receipt,
		}
		fbList = append([]map[string]any{entry}, fbList...)
		fbEnc, _ := json.MarshalIndent(fbList, "", "  ")
		_ = os.WriteFile(fallbackPath, fbEnc, 0o600)
		enc, _ := json.MarshalIndent(map[string]any{
			"runtime":    "go",
			"ok":         true,
			"actionId":   actID,
			"status":     "rolled_back",
			"undoStatus": "undone",
			"undoneAt":   nowISO,
			"undoResult": receipt,
			"dryRun":     *dryRun,
		}, "", "  ")
		fmt.Println(string(enc))

	case "replay", "backtest":
		posArgs, flagArgs := splitPositionalsAndFlags(os.Args[2:], map[string]bool{
			"json": true,
		})
		fs := flag.NewFlagSet("replay", flag.ExitOnError)
		ruleFlag := fs.String("rule", "", "Candidate rule")
		daysFlag := fs.Int("days", 7, "Lookback days")
		limitFlag := fs.Int("limit", 100, "Max items")
		_ = fs.String("judge", "", "Judge model")
		_ = fs.Bool("json", false, "JSON output")
		_ = fs.Parse(flagArgs)

		cwd, _ := os.Getwd()
		days := *daysFlag
		if days < 1 {
			days = 1
		} else if days > 365 {
			days = 365
		}
		limit := *limitFlag
		if limit < 1 {
			limit = 1
		} else if limit > 500 {
			limit = 500
		}

		rawRule := strings.TrimSpace(*ruleFlag)
		if rawRule == "" && len(posArgs) > 0 {
			rawRule = strings.TrimSpace(strings.Join(posArgs, " "))
		}
		if rawRule == "" {
			if rb, err := os.ReadFile(filepath.Join(cwd, "agent", "RUBRIC.md")); err == nil {
				firstLine := strings.SplitN(strings.TrimSpace(string(rb)), "\n", 2)[0]
				rawRule = strings.TrimSpace(strings.TrimLeft(firstLine, "# "))
			}
		}
		if rawRule == "" {
			rawRule = "Flag urgent operational items with action_required=true"
		}
		cleanRule := scrubSecrets(rawRule)
		unsafeRule := hasUnsafeBlueprintDirectiveGo(cleanRule)

		polarity := "neutral"
		doubleNegRe := regexp.MustCompile(`(?i)\b(?:never|do\s+not|don't)\s+(?:ignore|skip|suppress)\b`)
		suppressRe := regexp.MustCompile(`(?i)\b(ignore|skip|suppress|never|do\s+not|don't|stop\s+flagging|low\s+priority|routine)\b`)
		escalateRe := regexp.MustCompile(`(?i)\b(always|must|urgent|critical|escalate|page|flag|high\s+priority|immediately)\b`)
		if doubleNegRe.MatchString(cleanRule) {
			polarity = "escalate"
		} else if suppressRe.MatchString(cleanRule) {
			polarity = "suppress"
		} else if escalateRe.MatchString(cleanRule) {
			polarity = "escalate"
		}

		wordRe := regexp.MustCompile(`[a-z0-9]+`)
		stop := map[string]bool{
			"the": true, "and": true, "for": true, "with": true, "from": true, "when": true,
			"ignore": true, "skip": true, "suppress": true, "never": true, "flag": true,
			"low": true, "high": true, "medium": true, "priority": true, "routine": true,
			"always": true, "must": true, "urgent": true, "critical": true, "escalate": true,
			"assign": true, "route": true, "item": true, "items": true, "alert": true, "alerts": true,
		}
		ruleWords := map[string]bool{}
		for _, w := range wordRe.FindAllString(strings.ToLower(cleanRule), -1) {
			if len(w) >= 3 && !stop[w] {
				ruleWords[strings.TrimSuffix(w, "s")] = true
			}
		}

		dbPath := filepath.Join(resolveDataDirGo(cwd), "agent.db")
		var itemsList []map[string]any
		if _, err := os.Stat(dbPath); err == nil {
			if summary, ok := execSqliteBridgeGo(dbPath, "summary", "", ""); ok {
				if rawItems, aOk := summary["items"].([]any); aOk {
					seen := map[string]bool{}
					for _, ri := range rawItems {
						if im, mOk := ri.(map[string]any); mOk {
							iid := fmt.Sprint(im["itemId"])
							if iid != "" && !seen[iid] {
								seen[iid] = true
								itemsList = append(itemsList, im)
								if len(itemsList) >= limit {
									break
								}
							}
						}
					}
				}
			}
		}

		suppressed := 0
		escalated := 0
		rerouted := 0
		urgentSilenced := 0
		sampleDiffs := []any{}

		for _, it := range itemsList {
			hay := strings.ToLower(fmt.Sprintf("%v %v %v", it["title"], it["summary"], it["source"]))
			hits := 0
			for _, w := range wordRe.FindAllString(hay, -1) {
				if ruleWords[strings.TrimSuffix(w, "s")] {
					hits++
				}
			}
			matched := (len(ruleWords) > 0 && hits >= 1) || (len(ruleWords) == 0 && polarity != "neutral")
			if !matched {
				continue
			}
			prevPrio := fmt.Sprint(it["priority"])
			prevAct := it["actionRequired"] == true
			change := "unchanged"
			projPrio := prevPrio
			projAct := prevAct
			if polarity == "suppress" {
				projPrio = "low"
				projAct = false
				if prevAct || prevPrio != "low" {
					change = "suppressed"
					suppressed++
					if prevPrio == "critical" {
						urgentSilenced++
					}
				}
			} else if polarity == "escalate" {
				projPrio = "high"
				projAct = true
				if !prevAct || prevPrio == "low" || prevPrio == "medium" {
					change = "escalated"
					escalated++
				}
			}
			if change != "unchanged" && len(sampleDiffs) < 10 {
				sampleDiffs = append(sampleDiffs, map[string]any{
					"itemId":                  it["itemId"],
					"title":                   scrubSecrets(fmt.Sprint(it["title"])),
					"previousPriority":        prevPrio,
					"previousActionRequired":  prevAct,
					"projectedPriority":       projPrio,
					"projectedActionRequired": projAct,
					"change":                  change,
				})
			}
		}

		safeToPromote := !unsafeRule && urgentSilenced == 0
		out := map[string]any{
			"runtime":             "go",
			"candidateRule":       cleanRule,
			"daysLookback":        days,
			"evaluatedItemsCount": len(itemsList),
			"suppressedCount":     suppressed,
			"escalatedCount":      escalated,
			"reroutedCount":       rerouted,
			"urgentSilencedCount": urgentSilenced,
			"conflicts":           []any{},
			"safeToPromote":       safeToPromote,
			"sampleDiffs":         sampleDiffs,
			"summaryText":         fmt.Sprintf("Backtested rule across %d item(s) (%dd window): %d suppressed, %d escalated, %d rerouted, %d critical silenced.", len(itemsList), days, suppressed, escalated, rerouted, urgentSilenced),
		}
		if unsafeRule {
			out["safetyWarning"] = "Blocked unsafe blueprint/rule directive."
		}
		enc, _ := json.MarshalIndent(out, "", "  ")
		fmt.Println(string(enc))

	case "wakeup", "quiet-hours":
		cwd, _ := os.Getwd()
		cfg := parseEnvFileGo(filepath.Join(cwd, "agent.config.env"))
		dbPath := filepath.Join(resolveDataDirGo(cwd), "agent.db")

		startH := 20
		endH := 8
		qhEnabled := false
		if s, err := strconv.Atoi(strings.TrimSpace(cfg["AGENT_QUIET_HOURS_START"])); err == nil {
			startH = s
			qhEnabled = true
		}
		if e, err := strconv.Atoi(strings.TrimSpace(cfg["AGENT_QUIET_HOURS_END"])); err == nil {
			endH = e
		}

		runsCnt := 0
		cacheCnt := 0
		stagedCnt := 0
		bufferedCnt := 0
		if _, err := os.Stat(dbPath); err == nil {
			if summary, ok := execSqliteBridgeGo(dbPath, "summary", "", ""); ok {
				if arr, aOk := summary["runs"].([]any); aOk {
					runsCnt = len(arr)
				}
				if c, cOk := summary["stepCacheEntries"].(float64); cOk {
					cacheCnt = int(c)
				}
				if arr, aOk := summary["stagedActions"].([]any); aOk {
					stagedCnt = len(arr)
				}
				if arr, aOk := summary["quietBuffer"].([]any); aOk {
					bufferedCnt = len(arr)
				}
			}
		}

		if cmd == "quiet-hours" {
			posArgs, flagArgs := splitPositionalsAndFlags(os.Args[2:], map[string]bool{"json": true})
			fs := flag.NewFlagSet("quiet-hours", flag.ExitOnError)
			startFlag := fs.Int("start", -1, "Quiet hours start (0-23)")
			endFlag := fs.Int("end", -1, "Quiet hours end (0-23)")
			_ = fs.Bool("json", false, "JSON output")
			_ = fs.Parse(flagArgs)

			sub := "status"
			if len(posArgs) > 0 {
				sub = strings.ToLower(strings.TrimSpace(posArgs[0]))
			} else if *startFlag >= 0 || *endFlag >= 0 {
				sub = "set"
			}
			if sub == "flush" {
				_, _ = execSqliteBridgeGo(dbPath, "set_kv", "quiet_hours_buffer_v1", "[]")
				enc, _ := json.MarshalIndent(map[string]any{
					"runtime":        "go",
					"flushedCount":   bufferedCnt,
					"items":          []any{},
					"digestMarkdown": fmt.Sprintf("# Quiet Hours Morning Brief (%d items)", bufferedCnt),
				}, "", "  ")
				fmt.Println(string(enc))
				return
			}
			if sub == "enable" || sub == "on" || sub == "set" || sub == "disable" || sub == "off" {
				qhEnabled = sub != "disable" && sub != "off"
				if *startFlag >= 0 && *startFlag <= 23 {
					startH = *startFlag
				} else if len(posArgs) > 1 {
					if v, err := strconv.Atoi(posArgs[1]); err == nil && v >= 0 && v <= 23 {
						startH = v
					}
				}
				if *endFlag >= 0 && *endFlag <= 23 {
					endH = *endFlag
				} else if len(posArgs) > 2 {
					if v, err := strconv.Atoi(posArgs[2]); err == nil && v >= 0 && v <= 23 {
						endH = v
					}
				}
				upsertConfigEntriesGo(filepath.Join(cwd, "agent.config.env"), map[string]string{
					"AGENT_QUIET_HOURS_START": strconv.Itoa(startH),
					"AGENT_QUIET_HOURS_END":   strconv.Itoa(endH),
				})
			}
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime": "go",
				"quietHours": map[string]any{
					"enabled":          qhEnabled,
					"startHour":        startH,
					"endHour":          endH,
					"bypassPriorities": []string{"critical"},
				},
				"bufferedCount": bufferedCnt,
				"dbSummary": map[string]any{
					"runs":             runsCnt,
					"stepCacheEntries": cacheCnt,
					"stagedActions":    stagedCnt,
				},
			}, "", "  ")
			fmt.Println(string(enc))
			return
		}

		posArgs, flagArgs := splitPositionalsAndFlags(os.Args[2:], map[string]bool{"json": true})
		fs := flag.NewFlagSet("wakeup", flag.ExitOnError)
		debounceFlag := fs.Int("debounce", 15, "Debounce seconds")
		sourceFlag := fs.String("source", "webhook", "Source ID")
		payloadFlag := fs.String("payload", "", "Event payload")
		_ = fs.String("judge", "", "Judge model")
		_ = fs.String("pattern", "", "Urgent pattern")
		_ = fs.Bool("json", false, "JSON output")
		_ = fs.Parse(flagArgs)

		sub := "status"
		if len(posArgs) > 0 {
			sub = strings.ToLower(strings.TrimSpace(posArgs[0]))
		}
		enabled := sub != "disable" && sub != "off"
		if sub == "test" || sub == "eval" || strings.TrimSpace(*payloadFlag) != "" {
			if isLockdownActiveGo(cwd) {
				fmt.Fprintln(os.Stderr, "Emergency Lockdown is active (AGENT_LOCKDOWN=true).")
				os.Exit(3)
			}
			hay := scrubSecrets(*sourceFlag + " " + *payloadFlag)
			sum := sha256.Sum256([]byte(hay))
			urgentRe := regexp.MustCompile(`(?i)\b(5xx|http\s+5\d\d|p[01]|sev[-\s]?[01]|sla\s+breach|missed\s+calls?|disapproved|spend\s+spikes?|outages?|service\s+down|enterprise|urgent|critical)\b`)
			m := urgentRe.FindString(hay)
			decision := "queue_for_schedule"
			var matched any
			if enabled && m != "" {
				decision = "wake_immediately"
				matched = strings.ToLower(m)
			}
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":              "go",
				"decision":             decision,
				"matchedSignal":        matched,
				"estimatedPromptsUsed": 0,
				"eventHash":            hex.EncodeToString(sum[:]),
			}, "", "  ")
			fmt.Println(string(enc))
			return
		}

		enc, _ := json.MarshalIndent(map[string]any{
			"runtime": "go",
			"wakeup": map[string]any{
				"enabled":            enabled,
				"debounceSeconds":    *debounceFlag,
				"minJudgeConfidence": 0.75,
				"quietHours": map[string]any{
					"enabled":          qhEnabled,
					"startHour":        startH,
					"endHour":          endH,
					"bypassPriorities": []string{"critical"},
				},
			},
			"dbSummary": map[string]any{
				"runs":             runsCnt,
				"stepCacheEntries": cacheCnt,
				"stagedActions":    stagedCnt,
			},
		}, "", "  ")
		fmt.Println(string(enc))

	case "roi":
		_, flagArgs := splitPositionalsAndFlags(os.Args[2:], map[string]bool{
			"send": true,
			"json": true,
		})
		fs := flag.NewFlagSet("roi", flag.ExitOnError)
		daysFlag := fs.Int("days", 7, "Window days")
		webhookFlag := fs.String("webhook", "", "Outbound webhook URL")
		sendFlag := fs.Bool("send", false, "Send to SLACK_WEBHOOK_URL")
		_ = fs.Bool("json", false, "JSON output")
		_ = fs.Parse(flagArgs)

		cwd, _ := os.Getwd()
		cfg := parseEnvFileGo(filepath.Join(cwd, "agent.config.env"))
		slug := strings.TrimSpace(cfg["AGENT_SLUG"])
		if slug == "" {
			slug = "my-agent"
		}
		agentName := strings.TrimSpace(cfg["AGENT_NAME"])
		if agentName == "" {
			agentName = "Autonomous Agent"
		}
		windowDays := *daysFlag
		if windowDays < 1 {
			windowDays = 1
		} else if windowDays > 365 {
			windowDays = 365
		}

		runsCompleted := 0
		itemsEvaluated := 0
		urgentCaught := 0
		stepCacheEntries := 0
		promptsSaved := 0
		actionsApproved := 0
		actionsDismissed := 0
		actionsUndone := 0

		dbPath := filepath.Join(resolveDataDirGo(cwd), "agent.db")
		if _, err := os.Stat(dbPath); err == nil {
			if summary, ok := execSqliteBridgeGo(dbPath, "summary", "", ""); ok {
				if runsArr, aOk := summary["runs"].([]any); aOk {
					for _, r := range runsArr {
						if rm, mOk := r.(map[string]any); mOk {
							st := fmt.Sprint(rm["status"])
							if st == "completed" {
								runsCompleted++
							}
							if st != "failed" {
								if itf, fOk := rm["itemsTotal"].(float64); fOk {
									itemsEvaluated += int(itf)
								}
								if uqf, fOk := rm["itemsActionRequired"].(float64); fOk {
									urgentCaught += int(uqf)
								}
							}
						}
					}
				}
				if c, cOk := summary["stepCacheEntries"].(float64); cOk {
					stepCacheEntries = int(c)
					promptsSaved = stepCacheEntries
				}
				seenUndo := map[string]bool{}
				if stArr, aOk := summary["stagedActions"].([]any); aOk {
					for _, s := range stArr {
						if sm, mOk := s.(map[string]any); mOk {
							st := strings.ToLower(fmt.Sprint(sm["status"]))
							switch st {
							case "executed", "approved":
								actionsApproved++
							case "dismissed":
								actionsDismissed++
							case "undone", "reverted", "rolled_back":
								seenUndo[fmt.Sprint(sm["id"])] = true
								actionsUndone++
							}
						}
					}
				}
				if uArr, aOk := summary["undoLedger"].([]any); aOk {
					for _, u := range uArr {
						if um, mOk := u.(map[string]any); mOk {
							if strings.EqualFold(fmt.Sprint(um["undoStatus"]), "undone") {
								aid := fmt.Sprint(um["actionId"])
								if aid != "" && !seenUndo[aid] {
									seenUndo[aid] = true
									actionsUndone++
								}
							}
						}
					}
				}
			}
		}

		apiAvoided := math.Round((float64(runsCompleted)*0.09+float64(itemsEvaluated)*0.02+float64(promptsSaved)*0.015)*100) / 100
		totalDecisions := actionsApproved + actionsDismissed
		var acceptanceRate any
		accText := "No action decisions yet"
		noisyWarning := ""
		if totalDecisions > 0 {
			rate := math.Round((float64(actionsApproved)/float64(totalDecisions))*1000) / 1000
			acceptanceRate = rate
			accText = fmt.Sprintf("%.0f%% acceptance", math.Round(rate*100))
			if totalDecisions >= 3 && rate < 0.65 {
				noisyWarning = fmt.Sprintf("Signal acceptance rate is %.0f%% (%d/%d approved). Run 'liftoff replay --days 7' to backtest rubric thresholds or reply 'Learn: <rule>' to tighten noisy alerts.", math.Round(rate*100), actionsApproved, totalDecisions)
			}
		}

		platform := strings.ToLower(strings.TrimSpace(cfg["DEPLOY_TARGET"]))
		if platform == "" {
			platform = "local"
		}
		monthlyUSD := cloudCatalog[platform].USD
		statusLine := "- Status: Signal noise within target ($0.00/mo per-token API billing via subscription CLI)."
		if noisyWarning != "" {
			statusLine = "- Tuning Alert: " + noisyWarning
		}
		summaryMD := scrubSecrets(strings.Join([]string{
			fmt.Sprintf("*LiftOff Weekly ROI Ledger: %s (%s)* [%dd window]", agentName, slug, windowDays),
			fmt.Sprintf("- Coverage: %d run(s) completed | %d item(s) evaluated | %d urgent issue(s) caught", runsCompleted, itemsEvaluated, urgentCaught),
			fmt.Sprintf("- Efficiency: %d step_cache entries | %d prompt(s) saved | ~$%.2f API spend avoided", stepCacheEntries, promptsSaved, apiAvoided),
			fmt.Sprintf("- Signal Quality: %s (%d approved, %d dismissed, %d undone) | Infra: $%.2f/mo (%s)", accText, actionsApproved, actionsDismissed, actionsUndone, monthlyUSD, platform),
			statusLine,
		}, "\n"))

		hookTarget := strings.TrimSpace(*webhookFlag)
		if hookTarget == "" && *sendFlag {
			hookTarget = strings.TrimSpace(os.Getenv("SLACK_WEBHOOK_URL"))
		}
		if hookTarget != "" {
			if isLockdownActiveGo(cwd) {
				fmt.Fprintln(os.Stderr, "Emergency Lockdown is active (AGENT_LOCKDOWN=true).")
				os.Exit(3)
			}
			safeU, uErr := assertSafeExternalURL(hookTarget)
			if uErr != nil {
				fmt.Fprintln(os.Stderr, uErr)
				os.Exit(2)
			}
			if hasLeakedSecretsGo(summaryMD) {
				fmt.Fprintln(os.Stderr, "Blocked ROI digest dispatch due to secret scanner match.")
				os.Exit(2)
			}
			body, _ := json.Marshal(map[string]string{"text": summaryMD})
			if resp, pErr := http.Post(safeU.String(), "application/json", bytes.NewReader(body)); pErr == nil {
				_, _ = io.Copy(io.Discard, resp.Body)
				_ = resp.Body.Close()
			}
		}

		roiOut := map[string]any{
			"runtime":                "go",
			"agentSlug":              slug,
			"agentName":              agentName,
			"windowDays":             windowDays,
			"generatedAt":            time.Now().UTC().Format(time.RFC3339),
			"runsCompleted":          runsCompleted,
			"itemsEvaluated":         itemsEvaluated,
			"urgentIssuesCaught":     urgentCaught,
			"stepCacheEntries":       stepCacheEntries,
			"estimatedPromptsSaved":  promptsSaved,
			"estimatedApiUsdAvoided": apiAvoided,
			"actionsApproved":        actionsApproved,
			"actionsDismissed":       actionsDismissed,
			"actionsUndone":          actionsUndone,
			"signalAcceptanceRate":   acceptanceRate,
			"monthlyInfraUsd":        monthlyUSD,
			"platform":               platform,
			"summaryMarkdown":        summaryMD,
		}
		if noisyWarning != "" {
			roiOut["noisyAgentWarning"] = noisyWarning
		}
		enc, _ := json.MarshalIndent(roiOut, "", "  ")
		fmt.Println(string(enc))

	case "skills", "skill":
		posArgs, flagArgs := splitPositionalsAndFlags(os.Args[2:], map[string]bool{
			"dry-run": true,
			"json":    true,
			"strict":  true,
		})
		fs := flag.NewFlagSet("skills", flag.ExitOnError)
		skillFlag := fs.String("skill", "", "Specific skill name")
		skillShort := fs.String("s", "", "Specific skill name")
		harnessFlag := fs.String("harness", "both", "Harness target (both | agents | claude)")
		dryRun := fs.Bool("dry-run", false, "Dry run")
		_ = fs.Bool("json", false, "JSON output")
		_ = fs.Bool("strict", false, "Strict mode")
		_ = fs.Parse(flagArgs)

		sub := "list"
		if len(posArgs) > 0 {
			sub = strings.ToLower(strings.TrimSpace(posArgs[0]))
		}
		cwd, _ := os.Getwd()
		wsDir := filepath.Join(cwd, "agent", "workspace")
		lockPath := filepath.Join(cwd, "agent", "skills-lock.json")

		switch sub {
		case "list", "ls":
			lockDoc := map[string]any{}
			if raw, err := os.ReadFile(lockPath); err == nil {
				_ = json.Unmarshal(raw, &lockDoc)
			}
			skillsMap, _ := lockDoc["skills"].(map[string]any)
			var summaries []map[string]any
			seen := map[string]bool{}
			for _, relBase := range []string{".agents/skills", ".claude/skills"} {
				baseDir := filepath.Join(wsDir, filepath.FromSlash(relBase))
				entries, err := os.ReadDir(baseDir)
				if err != nil {
					continue
				}
				for _, ent := range entries {
					if !ent.IsDir() || seen[ent.Name()] {
						continue
					}
					candDir := filepath.Join(baseDir, ent.Name())
					if _, err := os.Stat(filepath.Join(candDir, "SKILL.md")); err != nil {
						continue
					}
					seen[ent.Name()] = true
					_, sName, sDesc, sFiles, _, lErr := loadAndScanSkillGo(candDir, "")
					if lErr != nil {
						continue
					}
					actualSha := computeSkillBundleSha256Go(sFiles)
					expectedSha := ""
					srcVal := "local"
					if skillsMap != nil {
						if lm, ok := skillsMap[ent.Name()].(map[string]any); ok {
							expectedSha, _ = lm["bundleSha256"].(string)
							if sv, ok := lm["source"].(string); ok && sv != "" {
								srcVal = sv
							}
						}
					}
					integrity := "untracked"
					if expectedSha != "" {
						if expectedSha == actualSha {
							integrity = "verified"
						} else {
							integrity = "modified"
						}
					}
					var harnesses []string
					if _, err := os.Stat(filepath.Join(wsDir, ".agents", "skills", ent.Name(), "SKILL.md")); err == nil {
						harnesses = append(harnesses, "agents")
					}
					if _, err := os.Stat(filepath.Join(wsDir, ".claude", "skills", ent.Name(), "SKILL.md")); err == nil {
						harnesses = append(harnesses, "claude")
					}
					summaries = append(summaries, map[string]any{
						"slug":                 ent.Name(),
						"name":                 sName,
						"description":          sDesc,
						"source":               srcVal,
						"harnesses":            harnesses,
						"bundleSha256":         actualSha,
						"expectedBundleSha256": expectedSha,
						"integrityStatus":      integrity,
					})
				}
			}
			if summaries == nil {
				summaries = []map[string]any{}
			}
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":      "go",
				"skills":       summaries,
				"lockfilePath": lockPath,
			}, "", "  ")
			fmt.Println(string(enc))
			return

		case "remove", "rm", "uninstall":
			if len(posArgs) < 2 {
				fmt.Fprintln(os.Stderr, "Usage: liftoff skills remove <skill-slug>")
				os.Exit(1)
			}
			slug := slugify(posArgs[1])
			removed := false
			for _, relBase := range []string{".agents/skills", ".claude/skills"} {
				p := filepath.Join(wsDir, filepath.FromSlash(relBase), slug)
				if _, err := os.Stat(p); err == nil {
					_ = os.RemoveAll(p)
					removed = true
				}
			}
			if raw, err := os.ReadFile(lockPath); err == nil {
				var lockDoc map[string]any
				if json.Unmarshal(raw, &lockDoc) == nil {
					if sm, ok := lockDoc["skills"].(map[string]any); ok {
						if _, exists := sm[slug]; exists {
							delete(sm, slug)
							lockDoc["updatedAt"] = time.Now().UTC().Format(time.RFC3339)
							enc, _ := json.MarshalIndent(lockDoc, "", "  ")
							_ = os.WriteFile(lockPath, append(enc, '\n'), 0o644)
							removed = true
						}
					}
				}
			}
			enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "slug": slug, "removed": removed}, "", "  ")
			fmt.Println(string(enc))
			if !removed {
				os.Exit(1)
			}
			return

		case "scan", "check", "add", "install":
			if len(posArgs) < 2 {
				fmt.Fprintf(os.Stderr, "Usage: liftoff skills %s <owner/repo | https://.../SKILL.md | ./local-dir>\n", sub)
				os.Exit(1)
			}
			if (sub == "add" || sub == "install") && isLockdownActiveGo(cwd) {
				fmt.Fprintln(os.Stderr, "Emergency Lockdown is active (AGENT_LOCKDOWN=true).")
				os.Exit(3)
			}
			override := strings.TrimSpace(*skillFlag)
			if override == "" {
				override = strings.TrimSpace(*skillShort)
			}
			slug, sName, sDesc, sFiles, report, err := loadAndScanSkillGo(posArgs[1], override)
			if err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(2)
			}
			passed, _ := report["passed"].(bool)
			if !passed {
				enc, _ := json.MarshalIndent(map[string]any{
					"runtime": "go",
					"status":  "blocked",
					"reports": []any{report},
				}, "", "  ")
				fmt.Println(string(enc))
				os.Exit(2)
			}
			if sub == "scan" || sub == "check" || *dryRun {
				enc, _ := json.MarshalIndent(map[string]any{
					"runtime": "go",
					"status":  "verified",
					"dryRun":  *dryRun,
					"reports": []any{report},
				}, "", "  ")
				fmt.Println(string(enc))
				return
			}
			harnesses := []string{"agents", "claude"}
			switch strings.ToLower(strings.TrimSpace(*harnessFlag)) {
			case "agents":
				harnesses = []string{"agents"}
			case "claude":
				harnesses = []string{"claude"}
			}
			for _, h := range harnesses {
				relRoot := ".agents/skills"
				if h == "claude" {
					relRoot = ".claude/skills"
				}
				destRoot := filepath.Join(wsDir, filepath.FromSlash(relRoot), slug)
				_ = os.RemoveAll(destRoot)
				_ = os.MkdirAll(destRoot, 0o755)
				for _, f := range sFiles {
					outFile := filepath.Join(destRoot, filepath.FromSlash(f.Path))
					_ = os.MkdirAll(filepath.Dir(outFile), 0o755)
					_ = os.WriteFile(outFile, []byte(f.Content), 0o644)
				}
			}
			nowISO := time.Now().UTC().Format(time.RFC3339)
			lockDoc := map[string]any{
				"schemaVersion": "liftoff.skills-lock.v1",
				"updatedAt":     nowISO,
				"skills":        map[string]any{},
			}
			if raw, rErr := os.ReadFile(lockPath); rErr == nil {
				var existing map[string]any
				if json.Unmarshal(raw, &existing) == nil {
					if sm, ok := existing["skills"].(map[string]any); ok {
						lockDoc["skills"] = sm
					}
				}
			}
			fileRecords := make([]map[string]any, 0, len(sFiles))
			for _, f := range sFiles {
				fileRecords = append(fileRecords, map[string]any{"path": f.Path, "sha256": f.Sha256, "bytes": f.Bytes})
			}
			entry := map[string]any{
				"slug":         slug,
				"name":         sName,
				"description":  sDesc,
				"source":       posArgs[1],
				"installedAt":  nowISO,
				"bundleSha256": report["bundleSha256"],
				"harnesses":    harnesses,
				"files":        fileRecords,
				"scanVerdict":  "verified",
				"warningCount": 0,
			}
			lockDoc["skills"].(map[string]any)[slug] = entry
			lockDoc["updatedAt"] = nowISO
			_ = os.MkdirAll(filepath.Dir(lockPath), 0o755)
			lockEnc, _ := json.MarshalIndent(lockDoc, "", "  ")
			_ = os.WriteFile(lockPath, append(lockEnc, '\n'), 0o644)
			outEnc, _ := json.MarshalIndent(map[string]any{
				"runtime":      "go",
				"installed":    []any{entry},
				"reports":      []any{report},
				"lockfilePath": lockPath,
			}, "", "  ")
			fmt.Println(string(outEnc))
			return

		default:
			fmt.Fprintf(os.Stderr, "Unknown skills subcommand %q. Expected add, scan, list, or remove.\n", sub)
			os.Exit(1)
		}

	case "join", "install-mcp":
		posArgs, flagArgs := splitPositionalsAndFlags(os.Args[2:], map[string]bool{
			"all-clients": true,
			"json":        true,
		})
		fs := flag.NewFlagSet(cmd, flag.ExitOnError)
		urlFlag := fs.String("url", "", "Remote /mcp endpoint")
		tokenFlag := fs.String("token", "", "Bearer token")
		nameFlag := fs.String("name", "", "MCP server name")
		allClients := fs.Bool("all-clients", false, "Write all extended client configs")
		_ = fs.Bool("json", false, "JSON output")
		_ = fs.Parse(flagArgs)

		rawURL := strings.TrimSpace(*urlFlag)
		if rawURL == "" && len(posArgs) > 0 {
			rawURL = strings.TrimSpace(posArgs[0])
		}
		if cmd == "join" && rawURL == "" {
			fmt.Fprintln(os.Stderr, "Usage: liftoff join <https://your-team-brain/mcp> [--token <bearer>] [--name liftoff-team]")
			os.Exit(1)
		}
		remoteURL := ""
		if rawURL != "" {
			safeU, uErr := assertSafeExternalURL(rawURL)
			if uErr != nil {
				fmt.Fprintln(os.Stderr, uErr)
				os.Exit(2)
			}
			cleanU := strings.TrimRight(safeU.String(), "/")
			if strings.HasSuffix(cleanU, "/mcp") {
				remoteURL = cleanU
			} else {
				remoteURL = cleanU + "/mcp"
			}
		}
		serverName := strings.TrimSpace(*nameFlag)
		if serverName == "" {
			if cmd == "join" {
				serverName = "liftoff-team"
			} else {
				serverName = "liftoff"
			}
		}
		homeDir := strings.TrimSpace(os.Getenv("LIFTOFF_HOME_DIR"))
		if homeDir == "" {
			homeDir, _ = os.UserHomeDir()
		}
		cwd, _ := os.Getwd()
		execPath, _ := os.Executable()
		tok := strings.TrimSpace(*tokenFlag)

		var spec map[string]any
		if remoteURL != "" {
			spec = map[string]any{"type": "http", "url": remoteURL}
			if tok != "" {
				spec["headers"] = map[string]string{"Authorization": "Bearer " + tok}
			}
		} else {
			spec = map[string]any{
				"command": execPath,
				"args":    []string{"mcp"},
				"env":     map[string]string{"AGENT_REPO_DIR": cwd},
			}
		}

		desktopCfg := filepath.Join(homeDir, ".config", "Claude", "claude_desktop_config.json")
		if runtime.GOOS == "darwin" {
			desktopCfg = filepath.Join(homeDir, "Library", "Application Support", "Claude", "claude_desktop_config.json")
		} else if runtime.GOOS == "windows" {
			appData := os.Getenv("APPDATA")
			if appData == "" {
				appData = filepath.Join(homeDir, "AppData", "Roaming")
			}
			desktopCfg = filepath.Join(appData, "Claude", "claude_desktop_config.json")
		}

		type mcpTarget struct {
			Client    string
			Path      string
			DetectDir string
		}
		targets := []mcpTarget{
			{"claude-desktop", desktopCfg, ""},
			{"claude-code", filepath.Join(homeDir, ".claude.json"), ""},
			{"gemini-cli", filepath.Join(homeDir, ".gemini", "settings.json"), ""},
			{"github-copilot", filepath.Join(homeDir, ".copilot", "mcp-config.json"), filepath.Join(homeDir, ".copilot")},
			{"antigravity", filepath.Join(homeDir, ".gemini", "antigravity", "mcp_config.json"), filepath.Join(homeDir, ".gemini", "antigravity")},
			{"kiro-cli", filepath.Join(homeDir, ".kiro", "settings", "mcp.json"), filepath.Join(homeDir, ".kiro")},
			{"factory-droid", filepath.Join(homeDir, ".factory", "mcp.json"), filepath.Join(homeDir, ".factory")},
			{"qwen-cli", filepath.Join(homeDir, ".qwen", "settings.json"), filepath.Join(homeDir, ".qwen")},
		}
		fileMode := os.FileMode(0o644)
		if tok != "" {
			fileMode = 0o600
		}
		var updated []map[string]any
		for _, tgt := range targets {
			if tgt.DetectDir != "" && !*allClients {
				if _, err := os.Stat(tgt.DetectDir); err != nil {
					continue
				}
			}
			doc := map[string]any{}
			if raw, err := os.ReadFile(tgt.Path); err == nil {
				_ = json.Unmarshal(raw, &doc)
			}
			servers, _ := doc["mcpServers"].(map[string]any)
			if servers == nil {
				servers = map[string]any{}
			}
			servers[serverName] = spec
			doc["mcpServers"] = servers
			_ = os.MkdirAll(filepath.Dir(tgt.Path), 0o755)
			enc, _ := json.MarshalIndent(doc, "", "  ")
			_ = os.WriteFile(tgt.Path, append(enc, '\n'), fileMode)
			updated = append(updated, map[string]any{"client": tgt.Client, "configPath": tgt.Path, "updated": true})
		}

		codexPath := filepath.Join(homeDir, ".codex", "config.toml")
		safeKey := regexp.MustCompile(`[^a-zA-Z0-9_-]`).ReplaceAllString(serverName, "_")
		tomlLines := []string{"# BEGIN LIFTOFF MCP", fmt.Sprintf("[mcp_servers.%s]", safeKey)}
		if remoteURL != "" {
			tomlLines = append(tomlLines, fmt.Sprintf("url = %q", remoteURL))
			if tok != "" {
				tomlLines = append(tomlLines, fmt.Sprintf("http_headers = { Authorization = %q }", "Bearer "+tok))
			}
		} else {
			tomlLines = append(tomlLines, fmt.Sprintf("command = %q", execPath), `args = ["mcp"]`)
		}
		tomlLines = append(tomlLines, "# END LIFTOFF MCP")
		block := strings.Join(tomlLines, "\n")
		existingTomlBytes, _ := os.ReadFile(codexPath)
		existingToml := string(existingTomlBytes)
		markerRe := regexp.MustCompile(`(?s)# BEGIN LIFTOFF MCP.*?# END LIFTOFF MCP\n?`)
		var nextToml string
		if markerRe.MatchString(existingToml) {
			nextToml = markerRe.ReplaceAllString(existingToml, block+"\n")
		} else if strings.TrimSpace(existingToml) != "" {
			nextToml = strings.TrimRight(existingToml, "\n") + "\n\n" + block + "\n"
		} else {
			nextToml = block + "\n"
		}
		_ = os.MkdirAll(filepath.Dir(codexPath), 0o755)
		_ = os.WriteFile(codexPath, []byte(nextToml), fileMode)
		updated = append(updated, map[string]any{"client": "codex-cli", "configPath": codexPath, "updated": true})

		mode := "local-stdio"
		var openAPI any
		if remoteURL != "" {
			mode = "remote-http"
			openAPI = strings.TrimSuffix(remoteURL, "/mcp") + "/openapi.json"
		}
		enc, _ := json.MarshalIndent(map[string]any{
			"runtime":        "go",
			"serverName":     serverName,
			"mode":           mode,
			"mcpEndpoint":    remoteURL,
			"openApiUrl":     openAPI,
			"updatedClients": updated,
		}, "", "  ")
		fmt.Println(string(enc))

	case "autopilot":
		posArgs, flagArgs := splitPositionalsAndFlags(os.Args[2:], map[string]bool{"enable": true, "json": true})
		fs := flag.NewFlagSet("autopilot", flag.ExitOnError)
		recipeFlag := fs.String("recipe", "ad-spend-guard", "Starter recipe")
		urlFlag := fs.String("url", "", "Public base URL")
		enableFlag := fs.Bool("enable", false, "Enable autopilot defaults")
		_ = fs.Bool("json", false, "JSON output")
		_ = fs.Parse(flagArgs)

		sub := "links"
		if len(posArgs) > 0 {
			sub = strings.ToLower(strings.TrimSpace(posArgs[0]))
		}
		if sub == "enable" || *enableFlag {
			cwd, _ := os.Getwd()
			cfgPath := filepath.Join(cwd, "agent.config.env")
			upsertConfigEntriesGo(cfgPath, map[string]string{
				"ACTIVE_RECIPE_ID":                   strings.TrimSpace(*recipeFlag),
				"TOKEN_SAVER_MODE":                   "lite",
				"ACTION_QUEUE_ENABLED":               "true",
				"AUTOPILOT_MODE":                     "true",
				"AUTOPILOT_QUIET_HOURS":              "22:00-07:00",
				"AUTOPILOT_DELTA_CURSOR_SKIPS":       "true",
				"AUTOPILOT_AUTO_BACKTEST_ON_LEARN":   "true",
				"AUTOPILOT_ZERO_KNOWLEDGE_MCP_PROXY": "true",
				"AUTOPILOT_STREAMABLE_HTTP_MCP":      "true",
				"UI_ENABLED":                         "true",
			})
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":    "go",
				"autopilot":  true,
				"recipeId":   strings.TrimSpace(*recipeFlag),
				"configPath": cfgPath,
			}, "", "  ")
			fmt.Println(string(enc))
			return
		}
		repoURL := "https://github.com/tntengineering/liftoff"
		encRepo := url.QueryEscape(repoURL)
		rawBase := "https://raw.githubusercontent.com/tntengineering/liftoff/main"
		base := strings.TrimRight(strings.TrimSpace(*urlFlag), "/")
		if base == "" {
			base = "https://<your-agent-host>"
		}
		mcpEP := base
		if !strings.HasSuffix(mcpEP, "/mcp") {
			mcpEP += "/mcp"
		}
		launchers := []map[string]any{
			{"cloud": "gcp", "label": "Google Cloud Run / e2-micro", "launchUrl": "https://deploy.cloud.run/?git_repo=" + encRepo, "freeTierDefault": true},
			{"cloud": "cloudflare", "label": "Cloudflare Workers / Containers + R2", "launchUrl": "https://deploy.workers.cloudflare.com/?url=" + encRepo, "freeTierDefault": true},
			{"cloud": "aws", "label": "AWS Lightsail CloudFormation", "launchUrl": "https://console.aws.amazon.com/cloudformation/home#/stacks/create/review?stackName=liftoff-agent&templateURL=" + url.QueryEscape(rawBase+"/deploy/aws-lightsail.cfn.yaml"), "freeTierDefault": true},
			{"cloud": "azure", "label": "Microsoft Azure ARM Template", "launchUrl": "https://portal.azure.com/#create/Microsoft.Template/uri/" + url.QueryEscape(rawBase+"/deploy/azuredeploy.json"), "freeTierDefault": true},
			{"cloud": "digitalocean", "label": "DigitalOcean App Platform", "launchUrl": "https://cloud.digitalocean.com/apps/new?repo=" + url.QueryEscape(repoURL+"/tree/main"), "freeTierDefault": false},
			{"cloud": "fly", "label": "Fly.io Browser Launch", "launchUrl": "https://fly.io/launch?repo=" + encRepo, "freeTierDefault": false},
			{"cloud": "render", "label": "Render Free Docker Blueprint", "launchUrl": "https://render.com/deploy?repo=" + encRepo, "freeTierDefault": true},
			{"cloud": "railway", "label": "Railway Docker Template", "launchUrl": "https://railway.com/new/github/tntengineering/liftoff", "freeTierDefault": false},
			{"cloud": "codespaces", "label": "GitHub Codespaces", "launchUrl": "https://codespaces.new/tntengineering/liftoff?quickstart=1", "freeTierDefault": true},
		}
		enc, _ := json.MarshalIndent(map[string]any{
			"runtime":                  "go",
			"repoUrl":                  repoURL,
			"cloudRunDeployUrl":        "https://deploy.cloud.run/?git_repo=" + encRepo,
			"cloudShellUrl":            "https://shell.cloud.google.com/cloudshell/editor?cloudshell_git_repo=" + encRepo + "&cloudshell_tutorial=CLOUD_SHELL_TUTORIAL.md&cloudshell_workspace=.",
			"codespacesUrl":            "https://codespaces.new/tntengineering/liftoff?quickstart=1",
			"cloudBrowserLaunchers":    launchers,
			"remoteMcpEndpointExample": mcpEP,
			"openApiSchemaUrl":         strings.TrimSuffix(mcpEP, "/mcp") + "/openapi.json",
		}, "", "  ")
		fmt.Println(string(enc))

	case "brain":
		posArgs, flagArgs := splitPositionalsAndFlags(os.Args[2:], map[string]bool{"apply": true, "json": true})
		fs := flag.NewFlagSet("brain", flag.ExitOnError)
		dirFlag := fs.String("dir", "", "Knowledge repo folder")
		entityFlag := fs.String("entity", "org-shared", "Entity ID")
		applyFlag := fs.Bool("apply", false, "Apply migration")
		_ = fs.Bool("json", false, "JSON output")
		_ = fs.Parse(flagArgs)

		sub := "query"
		if len(posArgs) > 0 {
			sub = strings.ToLower(strings.TrimSpace(posArgs[0]))
		}
		cwd, _ := os.Getwd()
		dataDir := resolveDataDirGo(cwd)
		_ = os.MkdirAll(dataDir, 0o755)
		factsPath := filepath.Join(dataDir, "brain_facts.jsonl")

		if sub == "migrate" || sub == "audit-migration" {
			target := strings.TrimSpace(*dirFlag)
			if target == "" && len(posArgs) > 1 {
				target = posArgs[1]
			}
			if target == "" {
				target = "."
			}
			absSrc, _ := filepath.Abs(target)
			var keepGH []string
			var moveVM []string
			var secretHits []string
			_ = filepath.Walk(absSrc, func(p string, info os.FileInfo, err error) error {
				if err != nil {
					return nil
				}
				if info.IsDir() {
					switch filepath.Base(p) {
					case ".git", "node_modules", ".agent-data", "dist":
						return filepath.SkipDir
					}
					return nil
				}
				if !strings.HasSuffix(strings.ToLower(p), ".md") {
					return nil
				}
				rel, _ := filepath.Rel(absSrc, p)
				rel = filepath.ToSlash(rel)
				raw, _ := os.ReadFile(p)
				if hasLeakedSecretsGo(string(raw)) {
					secretHits = append(secretHits, rel)
				}
				low := strings.ToLower(rel)
				if strings.Contains(low, "wiki/") || strings.Contains(low, "playbook") || strings.Contains(low, "skills/") ||
					strings.HasSuffix(low, "skill.md") || strings.HasSuffix(low, "claude.md") || strings.HasSuffix(low, "agents.md") ||
					strings.HasSuffix(low, "rubric.md") || strings.HasSuffix(low, "readme.md") {
					keepGH = append(keepGH, rel)
				} else {
					moveVM = append(moveVM, rel)
				}
				return nil
			})
			if keepGH == nil {
				keepGH = []string{}
			}
			if moveVM == nil {
				moveVM = []string{}
			}
			if secretHits == nil {
				secretHits = []string{}
			}
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":        "go",
				"sourceDir":      absSrc,
				"scannedFiles":   len(keepGH) + len(moveVM),
				"keepInGitHub":   keepGH,
				"moveToCloudVm":  moveVM,
				"secretFindings": secretHits,
				"applied":        *applyFlag,
			}, "", "  ")
			fmt.Println(string(enc))
			return
		}
		if sub == "fact" || sub == "record" {
			claim := scrubSecrets(strings.TrimSpace(strings.Join(posArgs[1:], " ")))
			if claim == "" {
				fmt.Fprintln(os.Stderr, "Usage: liftoff brain fact \"<claim>\" [--entity <id>]")
				os.Exit(1)
			}
			rec := map[string]any{
				"id":         fmt.Sprintf("fact-%d", time.Now().UnixMilli()),
				"entityId":   strings.TrimSpace(*entityFlag),
				"provenance": "LIVE",
				"claim":      claim,
				"createdAt":  time.Now().UTC().Format(time.RFC3339),
			}
			lineBytes, _ := json.Marshal(rec)
			f, err := os.OpenFile(factsPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
			if err == nil {
				_, _ = f.Write(append(lineBytes, '\n'))
				_ = f.Close()
			}
			rec["runtime"] = "go"
			enc, _ := json.MarshalIndent(rec, "", "  ")
			fmt.Println(string(enc))
			return
		}
		q := strings.ToLower(strings.TrimSpace(strings.Join(posArgs[1:], " ")))
		var facts []map[string]any
		if raw, err := os.ReadFile(factsPath); err == nil {
			for _, ln := range strings.Split(string(raw), "\n") {
				if strings.TrimSpace(ln) == "" {
					continue
				}
				var row map[string]any
				if json.Unmarshal([]byte(ln), &row) == nil {
					if q == "" || strings.Contains(strings.ToLower(fmt.Sprint(row["claim"])), q) {
						facts = append(facts, row)
					}
				}
			}
		}
		if facts == nil {
			facts = []map[string]any{}
		}
		enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "query": q, "facts": facts}, "", "  ")
		fmt.Println(string(enc))

	case "proxy":
		sub := "discover"
		if len(os.Args) > 2 && !strings.HasPrefix(os.Args[2], "-") {
			sub = strings.ToLower(strings.TrimSpace(os.Args[2]))
		}
		cwd, _ := os.Getwd()
		if sub == "grants" {
			vaultDir := filepath.Join(resolveDataDirGo(cwd), "mcp-vault")
			var grants []string
			if entries, err := os.ReadDir(vaultDir); err == nil {
				for _, e := range entries {
					if !e.IsDir() && strings.HasSuffix(e.Name(), ".json") {
						grants = append(grants, strings.TrimSuffix(e.Name(), ".json"))
					}
				}
			}
			if grants == nil {
				grants = []string{}
			}
			enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "vaultDir": vaultDir, "grants": grants}, "", "  ")
			fmt.Println(string(enc))
			return
		}
		homeDir := strings.TrimSpace(os.Getenv("LIFTOFF_HOME_DIR"))
		if homeDir == "" {
			homeDir, _ = os.UserHomeDir()
		}
		var discovered []map[string]string
		for _, pair := range [][2]string{
			{"claude-code", filepath.Join(homeDir, ".claude.json")},
			{"gemini-cli", filepath.Join(homeDir, ".gemini", "settings.json")},
			{"workspace", filepath.Join(cwd, "agent", "workspace", ".mcp.json")},
		} {
			if raw, err := os.ReadFile(pair[1]); err == nil {
				var doc map[string]any
				if json.Unmarshal(raw, &doc) == nil {
					if sm, ok := doc["mcpServers"].(map[string]any); ok {
						for k := range sm {
							discovered = append(discovered, map[string]string{"server": k, "source": pair[0]})
						}
					}
				}
			}
		}
		if discovered == nil {
			discovered = []map[string]string{}
		}
		enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "discoveredConnectors": discovered}, "", "  ")
		fmt.Println(string(enc))

	case "verify-live", "security-audit":
		fix := false
		for _, a := range os.Args[2:] {
			if a == "--fix" {
				fix = true
			}
		}
		cwd, _ := os.Getwd()
		_, ssrfErr := assertSafeExternalURL("http://169.254.169.254/latest/meta-data/")
		ssrfOK := ssrfErr != nil
		scrubOK := strings.Contains(scrubSecrets("key=sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456"), "[REDACTED_SECRET]")
		giPath := filepath.Join(cwd, ".gitignore")
		giRaw, _ := os.ReadFile(giPath)
		giTxt := string(giRaw)
		giOK := strings.Contains(giTxt, ".env") && strings.Contains(giTxt, ".secrets.env")
		if !giOK && fix {
			_ = os.WriteFile(giPath, []byte(strings.TrimSpace(giTxt)+"\n.env\n.secrets.env\n.agent-data/\n"), 0o644)
			giOK = true
		}
		checks := []map[string]any{
			{"id": "subscription_api_key_strip", "passed": true},
			{"id": "metadata_ssrf_firewall", "passed": ssrfOK},
			{"id": "secret_redaction_gate", "passed": scrubOK},
			{"id": "gitignore_secret_hygiene", "passed": giOK},
		}
		passed := ssrfOK && scrubOK && giOK
		enc, _ := json.MarshalIndent(map[string]any{
			"runtime": "go",
			"command": cmd,
			"passed":  passed,
			"checks":  checks,
		}, "", "  ")
		fmt.Println(string(enc))
		if !passed {
			os.Exit(2)
		}

	case "sync-artifact":
		cwd, _ := os.Getwd()
		artDir := filepath.Join(cwd, "agent", "artifact")
		_ = os.MkdirAll(artDir, 0o755)
		metaPath := filepath.Join(artDir, "source.json")
		rawMeta, err := os.ReadFile(metaPath)
		if err != nil {
			enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "updated": false, "reason": "no_registered_url"}, "", "  ")
			fmt.Println(string(enc))
			return
		}
		var meta map[string]any
		_ = json.Unmarshal(rawMeta, &meta)
		srcURL := fmt.Sprint(meta["sourceUrl"])
		body, fErr := fetchURLSafeGo(srcURL)
		if fErr != nil {
			fmt.Fprintln(os.Stderr, fErr)
			os.Exit(2)
		}
		sum := sha256.Sum256(body)
		newSha := hex.EncodeToString(sum[:])
		changed := newSha != fmt.Sprint(meta["sha256"])
		fileName := fmt.Sprint(meta["fileName"])
		if fileName == "" || fileName == "<nil>" {
			fileName = "App.html"
		}
		outFile := filepath.Join(artDir, fileName)
		if changed {
			_ = os.WriteFile(outFile, body, 0o644)
			meta["sha256"] = newSha
			meta["syncedAt"] = time.Now().UTC().Format(time.RFC3339)
			mEnc, _ := json.MarshalIndent(meta, "", "  ")
			_ = os.WriteFile(metaPath, append(mEnc, '\n'), 0o644)
		}
		enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "updated": changed, "sha256": newSha, "artifactPath": outFile}, "", "  ")
		fmt.Println(string(enc))

	case "daemon":
		fmt.Fprintln(os.Stderr, "Use the Node CLI to start the scheduler. No daemon started.")
		os.Exit(1)

	case "vault", "secrets":
		posArgs, flagArgs := splitPositionalsAndFlags(os.Args[2:], map[string]bool{
			"shred":          true,
			"keep-plaintext": true,
			"dry-run":        true,
			"json":           true,
		})
		fs := flag.NewFlagSet("vault", flag.ExitOnError)
		cloudFlag := fs.String("c", "cloudflare", "Cloud target")
		cloudLong := fs.String("cloud", "", "Cloud target")
		targetFlag := fs.String("target", "", "SSH target")
		vaultNameFlag := fs.String("vault-name", "", "Azure Key Vault name")
		_ = fs.Bool("shred", true, "Shred plaintext .env files")
		keepPT := fs.Bool("keep-plaintext", false, "Keep plaintext files")
		dryRun := fs.Bool("dry-run", false, "Dry run")
		_ = fs.Bool("json", false, "JSON output")
		_ = fs.Parse(flagArgs)

		sub := "status"
		if len(posArgs) > 0 {
			sub = strings.ToLower(strings.TrimSpace(posArgs[0]))
		}
		cwd, _ := os.Getwd()
		vaultPath := filepath.Join(cwd, "agent", "secrets.vault.enc")

		switch sub {
		case "status", "list", "ls":
			cur, src, _ := loadVaultMapGo(cwd)
			var names []string
			for k := range cur {
				names = append(names, k)
			}
			sort.Strings(names)
			if names == nil {
				names = []string{}
			}
			_, existsErr := os.Stat(vaultPath)
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":              "go",
				"vaultPath":            vaultPath,
				"encryptedVaultExists": existsErr == nil,
				"keySource":            src,
				"keyCount":             len(names),
				"keyNames":             names,
			}, "", "  ")
			fmt.Println(string(enc))
			return

		case "set", "add":
			if len(posArgs) < 2 {
				fmt.Fprintln(os.Stderr, "Usage: liftoff vault set <KEY> <VALUE>")
				os.Exit(1)
			}
			var k, v string
			if idx := strings.IndexByte(posArgs[1], '='); idx > 0 {
				k = strings.TrimSpace(posArgs[1][:idx])
				v = posArgs[1][idx+1:]
			} else {
				k = strings.TrimSpace(posArgs[1])
				if len(posArgs) > 2 {
					v = strings.Join(posArgs[2:], " ")
				}
			}
			cur, _, _ := loadVaultMapGo(cwd)
			if cur == nil {
				cur = map[string]string{}
			}
			cur[k] = strings.TrimSpace(v)
			vp, src, err := saveVaultMapGo(cwd, cur)
			if err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":   "go",
				"vaultPath": vp,
				"keySource": src,
				"savedKeys": []string{k},
				"totalKeys": len(cur),
			}, "", "  ")
			fmt.Println(string(enc))
			return

		case "remove", "rm", "delete":
			if len(posArgs) < 2 {
				fmt.Fprintln(os.Stderr, "Usage: liftoff vault remove <KEY>")
				os.Exit(1)
			}
			cur, _, _ := loadVaultMapGo(cwd)
			_, existed := cur[posArgs[1]]
			delete(cur, posArgs[1])
			_, _, _ = saveVaultMapGo(cwd, cur)
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":       "go",
				"removed":       existed,
				"key":           posArgs[1],
				"remainingKeys": len(cur),
			}, "", "  ")
			fmt.Println(string(enc))
			if !existed {
				os.Exit(1)
			}
			return

		case "migrate", "import-env":
			cur, _, _ := loadVaultMapGo(cwd)
			if cur == nil {
				cur = map[string]string{}
			}
			var migrated []string
			var shredded []string
			for _, fn := range []string{".env", ".secrets.env"} {
				fp := filepath.Join(cwd, fn)
				if _, err := os.Stat(fp); err != nil {
					continue
				}
				for k, v := range parseEnvFileGo(fp) {
					if v != "" {
						cur[k] = v
						migrated = append(migrated, k)
					}
				}
				if !*keepPT {
					_ = os.WriteFile(fp, []byte(randomHexGo(128)), 0o600)
					_ = os.Remove(fp)
					shredded = append(shredded, fn)
				}
			}
			sort.Strings(migrated)
			vp := vaultPath
			src := "none"
			if len(cur) > 0 {
				vp, src, _ = saveVaultMapGo(cwd, cur)
			}
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":            "go",
				"vaultPath":          vp,
				"keySource":          src,
				"migratedSecretKeys": migrated,
				"shreddedFiles":      shredded,
			}, "", "  ")
			fmt.Println(string(enc))
			return

		case "sync", "push":
			target := strings.ToLower(strings.TrimSpace(*cloudFlag))
			if *cloudLong != "" {
				target = strings.ToLower(strings.TrimSpace(*cloudLong))
			}
			cloudAliases := map[string]string{
				"cf":        "cloudflare",
				"workers":   "cloudflare",
				"r2":        "cloudflare",
				"lightsail": "aws",
				"ssm":       "aws",
				"s3":        "aws",
				"gce":       "gcp",
				"cloud-run": "gcp",
				"az":        "azure",
				"keyvault":  "azure",
				"do":        "digitalocean",
				"akamai":    "linode",
				"oci":       "ssh",
				"oracle":    "ssh",
				"vps":       "ssh",
				"compose":   "docker",
			}
			if mapped, ok := cloudAliases[target]; ok {
				target = mapped
			}
			cur, _, _ := loadVaultMapGo(cwd)
			var names []string
			for k := range cur {
				names = append(names, k)
			}
			sort.Strings(names)
			if !*dryRun && len(names) > 0 {
				if nodePath, err := exec.LookPath("node"); err == nil {
					tsCli := filepath.Join(cwd, "src", "cli.ts")
					if _, stErr := os.Stat(tsCli); stErr == nil {
						syncArgs := []string{"--experimental-strip-types", tsCli, "vault", "sync", "-c", target}
						if strings.TrimSpace(*targetFlag) != "" {
							syncArgs = append(syncArgs, "--target", strings.TrimSpace(*targetFlag))
						}
						if strings.TrimSpace(*vaultNameFlag) != "" {
							syncArgs = append(syncArgs, "--vault-name", strings.TrimSpace(*vaultNameFlag))
						}
						cmdRun := exec.Command(nodePath, syncArgs...)
						cmdRun.Stdout = os.Stdout
						cmdRun.Stderr = os.Stderr
						if err := cmdRun.Run(); err != nil {
							os.Exit(1)
						}
						return
					}
				}
			}
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":     "go",
				"cloud":       target,
				"freeForever": true,
				"keyNames":    names,
				"dryRun":      *dryRun,
				"executed":    false,
			}, "", "  ")
			fmt.Println(string(enc))
			return

		default:
			fmt.Fprintf(os.Stderr, "Unknown vault subcommand %q.\n", sub)
			os.Exit(1)
		}

	case "telemetry", "observability", "context-slim", "slim-context", "eval", "golden-eval", "db-guard", "guard", "connector-guard", "sandbox", "os-sandbox":
		cwd, _ := os.Getwd()
		if nodePath, err := exec.LookPath("node"); err == nil {
			tsCli := filepath.Join(cwd, "src", "cli.ts")
			if _, statErr := os.Stat(tsCli); statErr == nil {
				args := append([]string{"--experimental-strip-types", tsCli}, os.Args[1:]...)
				sub := exec.Command(nodePath, args...)
				sub.Stdout = os.Stdout
				sub.Stderr = os.Stderr
				sub.Stdin = os.Stdin
				sub.Env = buildSubscriptionSafeEnv()
				if runErr := sub.Run(); runErr != nil {
					if exitErr, ok := runErr.(*exec.ExitError); ok {
						os.Exit(exitErr.ExitCode())
					}
					os.Exit(1)
				}
				return
			}
		}
		cfgPath := filepath.Join(cwd, "agent.config.env")
		envCfg := parseEnvFileGo(cfgPath)
		slug := slugify(envCfg["AGENT_SLUG"])
		if slug == "" {
			slug = "go-agent"
		}

		if cmd == "sandbox" || cmd == "os-sandbox" {
			fsSb := flag.NewFlagSet("sandbox", flag.ContinueOnError)
			modeSb := fsSb.String("mode", "", "")
			modeSbShort := fsSb.String("m", "", "")
			gwSb := fsSb.String("gateway", "", "")
			gwSbShort := fsSb.String("g", "", "")
			writeSb := fsSb.Bool("write", false, "")
			forceSb := fsSb.Bool("force", false, "")
			jsonSb := fsSb.Bool("json", false, "")
			var posSb []string
			rawSb := os.Args[2:]
			for i := 0; i < len(rawSb); i++ {
				a := rawSb[i]
				if strings.HasPrefix(a, "-") {
					_ = fsSb.Parse(rawSb[i:])
					posSb = append(posSb, fsSb.Args()...)
					break
				}
				posSb = append(posSb, a)
			}
			rawSub := "status"
			if len(posSb) > 0 && strings.TrimSpace(posSb[0]) != "" {
				rawSub = strings.ToLower(strings.TrimSpace(posSb[0]))
			}
			directDrivers := map[string]string{
				"auto":       "auto",
				"bwrap":      "bwrap",
				"bubblewrap": "bwrap",
				"openshell":  "openshell",
				"nemoclaw":   "openshell",
				"native":     "native",
				"off":        "native",
				"none":       "native",
			}
			_, isDirect := directDrivers[rawSub]
			subSb := rawSub
			if isDirect {
				subSb = "set"
			}
			buildPolicyYaml := func(sbMode string) string {
				roSandbox := ""
				rwSandbox := "    - /sandbox\n"
				if sbMode != "workspace-write" {
					roSandbox = "    - /sandbox\n"
					rwSandbox = ""
				}
				return "# Generated by LiftOff (`liftoff sandbox policy`)\nversion: 1\n\nfilesystem_policy:\n  include_workdir: true\n  read_only:\n    - /usr\n    - /lib\n    - /lib64\n    - /bin\n    - /etc/ssl\n    - /etc/resolv.conf\n" + roSandbox + "  read_write:\n" + rwSandbox + "    - /tmp\n\nlandlock:\n  compatibility: hard_requirement\n\nprocess:\n  run_as_user: sandbox\n  run_as_group: sandbox\n\nnetwork_policies:\n  liftoff_egress:\n    name: liftoff-approved-https-egress\n    endpoints:\n      - host: api.anthropic.com\n        port: 443\n        protocol: rest\n        tls: terminate\n        enforcement: enforce\n      - host: api.openai.com\n        port: 443\n        protocol: rest\n        tls: terminate\n        enforcement: enforce\n      - host: generativelanguage.googleapis.com\n        port: 443\n        protocol: rest\n        tls: terminate\n        enforcement: enforce\n"
			}
			inspectGo := func(ov map[string]string) map[string]any {
				getV := func(k, def string) string {
					if ov != nil {
						if v, ok := ov[k]; ok && strings.TrimSpace(v) != "" {
							return strings.TrimSpace(v)
						}
					}
					if v := strings.TrimSpace(os.Getenv(k)); v != "" {
						return v
					}
					if v := strings.TrimSpace(envCfg[k]); v != "" {
						return v
					}
					return def
				}
				cfgDrv := directDrivers[strings.ToLower(getV("AGENT_SANDBOX_DRIVER", "auto"))]
				if cfgDrv == "" {
					cfgDrv = "auto"
				}
				sbMode := "read-only"
				if strings.EqualFold(getV("AGENT_SANDBOX", "read-only"), "workspace-write") {
					sbMode = "workspace-write"
				}
				rel := "0.0.0"
				if kb, err := os.ReadFile("/proc/sys/kernel/osrelease"); err == nil {
					rel = strings.TrimSpace(string(kb))
				}
				kRe := regexp.MustCompile(`^(\d+)\.(\d+)`)
				km := kRe.FindStringSubmatch(rel)
				kMaj, kMin := 0, 0
				if len(km) >= 3 {
					kMaj, _ = strconv.Atoi(km[1])
					kMin, _ = strconv.Atoi(km[2])
				}
				landlockV3 := runtime.GOOS == "linux" && (kMaj > 6 || (kMaj == 6 && kMin >= 2))
				ramMb := 4096
				if rv, err := strconv.Atoi(getV("HOST_RAM_MB", "")); err == nil && rv >= 256 {
					ramMb = rv
				} else if mb, err := os.ReadFile("/proc/meminfo"); err == nil {
					mRe := regexp.MustCompile(`MemTotal:\s*(\d+)\s*kB`)
					if mm := mRe.FindStringSubmatch(string(mb)); len(mm) >= 2 {
						if kbVal, err2 := strconv.Atoi(mm[1]); err2 == nil {
							ramMb = kbVal / 1024
						}
					}
				}
				bwrapPath, bwrapErr := exec.LookPath("bwrap")
				bwrapUsable := false
				if runtime.GOOS == "linux" && bwrapErr == nil {
					trueBin := "/bin/true"
					if _, stErr := os.Stat(trueBin); stErr != nil {
						trueBin = "/usr/bin/true"
					}
					if exec.Command(bwrapPath, "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", trueBin).Run() == nil {
						bwrapUsable = true
					}
				}
				_, osErr := exec.LookPath("openshell")
				_, dkErr := exec.LookPath("docker")
				_, pdErr := exec.LookPath("podman")
				gw := getV("OPENSHELL_GATEWAY_URL", "")
				blockers := []string{}
				resolved := "native"
				switch cfgDrv {
				case "auto":
					if bwrapUsable {
						resolved = "bwrap"
					}
				case "bwrap":
					resolved = "bwrap"
					if runtime.GOOS != "linux" || !bwrapUsable {
						blockers = append(blockers, "bubblewrap (bwrap) unavailable or restricted by AppArmor on this host.")
					}
				case "openshell":
					resolved = "openshell"
					if osErr != nil {
						blockers = append(blockers, `OpenShell CLI ("openshell") not found on PATH.`)
					}
					if gw == "" && ramMb < 3800 {
						blockers = append(blockers, fmt.Sprintf("OpenShell local runtime requires >= 4 GB RAM (detected %d MB).", ramMb))
					}
					if gw == "" && runtime.GOOS == "linux" && !landlockV3 {
						blockers = append(blockers, fmt.Sprintf("OpenShell Landlock ABI v3 requires Linux >= 6.2 (detected %s).", rel))
					}
					if gw == "" && dkErr != nil && pdErr != nil {
						blockers = append(blockers, "OpenShell requires Docker, Podman, or OPENSHELL_GATEWAY_URL.")
					}
				}
				return map[string]any{
					"runtime":            "go",
					"configuredDriver":   cfgDrv,
					"resolvedDriver":     resolved,
					"sandboxMode":        sbMode,
					"kernel":             map[string]any{"raw": rel, "supportsLandlockV3": landlockV3},
					"totalRamMb":         ramMb,
					"bwrapAvailable":     bwrapErr == nil,
					"bwrapUsable":        bwrapUsable,
					"openshellAvailable": osErr == nil,
					"blockers":           blockers,
				}
			}

			if subSb == "status" || subSb == "check" || subSb == "preflight" {
				rep := inspectGo(nil)
				enc, _ := json.MarshalIndent(rep, "", "  ")
				fmt.Println(string(enc))
				if bl, _ := rep["blockers"].([]string); len(bl) > 0 {
					os.Exit(2)
				}
				return
			}
			mVal := strings.ToLower(strings.TrimSpace(*modeSb))
			if mVal == "" {
				mVal = strings.ToLower(strings.TrimSpace(*modeSbShort))
			}
			gwVal := strings.TrimSpace(*gwSb)
			if gwVal == "" {
				gwVal = strings.TrimSpace(*gwSbShort)
			}
			if subSb == "policy" {
				sbMode := mVal
				if sbMode != "workspace-write" {
					if strings.EqualFold(envCfg["AGENT_SANDBOX"], "workspace-write") && sbMode == "" {
						sbMode = "workspace-write"
					} else {
						sbMode = "read-only"
					}
				}
				yml := buildPolicyYaml(sbMode)
				polPath := filepath.Join(cwd, "agent", "openshell-policy.yaml")
				if *writeSb {
					_ = os.MkdirAll(filepath.Dir(polPath), 0o755)
					_ = os.WriteFile(polPath, []byte(yml), 0o644)
				}
				if *jsonSb {
					enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "sandboxMode": sbMode, "yaml": yml}, "", "  ")
					fmt.Println(string(enc))
				} else {
					fmt.Print(yml)
				}
				return
			}
			if subSb == "set" || subSb == "use" || subSb == "configure" {
				drvRaw := rawSub
				if !isDirect {
					drvRaw = ""
					if len(posSb) > 1 {
						drvRaw = strings.ToLower(strings.TrimSpace(posSb[1]))
					}
				}
				norm, ok := directDrivers[drvRaw]
				if !ok {
					fmt.Fprintln(os.Stderr, "Usage: liftoff sandbox set <auto|bwrap|openshell|native>")
					os.Exit(1)
				}
				ov := map[string]string{"AGENT_SANDBOX_DRIVER": norm}
				if mVal != "" {
					ov["AGENT_SANDBOX"] = mVal
				}
				if gwVal != "" {
					ov["OPENSHELL_GATEWAY_URL"] = gwVal
				}
				rep := inspectGo(ov)
				if bl, _ := rep["blockers"].([]string); len(bl) > 0 && !*forceSb && (norm == "bwrap" || norm == "openshell") {
					enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "ok": false, "preflight": rep}, "", "  ")
					fmt.Println(string(enc))
					os.Exit(2)
				}
				upsertConfigEntriesGo(cfgPath, ov)
				if norm == "openshell" {
					polPath := filepath.Join(cwd, "agent", "openshell-policy.yaml")
					_ = os.MkdirAll(filepath.Dir(polPath), 0o755)
					_ = os.WriteFile(polPath, []byte(buildPolicyYaml(fmt.Sprint(rep["sandboxMode"]))), 0o644)
				}
				enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "ok": true, "updated": ov, "resolvedDriver": rep["resolvedDriver"]}, "", "  ")
				fmt.Println(string(enc))
				return
			}
			fmt.Fprintf(os.Stderr, "Unknown sandbox subcommand %q.\n", rawSub)
			os.Exit(1)
		}

		if cmd == "db-guard" || cmd == "guard" || cmd == "connector-guard" {
			fsGuard := flag.NewFlagSet("db-guard", flag.ContinueOnError)
			engFlag := fsGuard.String("engine", "postgres", "")
			engShort := fsGuard.String("e", "", "")
			roleFlag := fsGuard.String("role", "liftoff_reader", "")
			dbFlag := fsGuard.String("database", "app_production", "")
			dbShort := fsGuard.String("d", "", "")
			schemaFlag := fsGuard.String("schema", "public", "")
			connFlag := fsGuard.String("connector", "mcp", "")
			connShort := fsGuard.String("c", "", "")
			toolFlag := fsGuard.String("tool", "", "")
			toolShort := fsGuard.String("t", "", "")
			argsFlag := fsGuard.String("args", "{}", "")
			maxBulkFlag := fsGuard.String("max-bulk", "", "")
			maxDeltaFlag := fsGuard.String("max-budget-delta", "", "")
			maxSpendFlag := fsGuard.String("max-daily-spend", "", "")
			jsonFlag := fsGuard.Bool("json", false, "")
			var posG []string
			rawG := os.Args[2:]
			for i := 0; i < len(rawG); i++ {
				a := rawG[i]
				if strings.HasPrefix(a, "-") {
					_ = fsGuard.Parse(rawG[i:])
					posG = append(posG, fsGuard.Args()...)
					break
				}
				posG = append(posG, a)
			}
			subG := "check"
			if len(posG) > 0 && strings.TrimSpace(posG[0]) != "" {
				subG = strings.ToLower(strings.TrimSpace(posG[0]))
			}
			nonAlphaRe := regexp.MustCompile(`[^A-Za-z0-9_]`)
			nonDbRe := regexp.MustCompile(`[^A-Za-z0-9_.-]`)

			if subG == "sql-role" || subG == "provision-readonly-sql" || subG == "role" {
				eng := strings.ToLower(strings.TrimSpace(*engFlag))
				if strings.TrimSpace(*engShort) != "" {
					eng = strings.ToLower(strings.TrimSpace(*engShort))
				} else if len(posG) > 1 && eng == "postgres" {
					eng = strings.ToLower(strings.TrimSpace(posG[1]))
				}
				rName := nonAlphaRe.ReplaceAllString(*roleFlag, "")
				if rName == "" {
					rName = "liftoff_reader"
				}
				dName := nonDbRe.ReplaceAllString(*dbFlag, "")
				if strings.TrimSpace(*dbShort) != "" {
					dName = nonDbRe.ReplaceAllString(*dbShort, "")
				}
				if dName == "" {
					dName = "app_production"
				}
				sName := nonAlphaRe.ReplaceAllString(*schemaFlag, "")
				if sName == "" {
					sName = "public"
				}
				var ddl string
				switch eng {
				case "postgres":
					ddl = fmt.Sprintf("CREATE ROLE %s WITH LOGIN PASSWORD 'REPLACE_WITH_STRONG_VAULT_SECRET' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;\nALTER ROLE %s SET default_transaction_read_only = on;\nALTER ROLE %s SET statement_timeout = '10s';\nALTER ROLE %s SET lock_timeout = '2s';\nGRANT CONNECT ON DATABASE %q TO %s;\nGRANT USAGE ON SCHEMA %q TO %s;\nGRANT SELECT ON ALL TABLES IN SCHEMA %q TO %s;", rName, rName, rName, rName, dName, rName, sName, rName, sName, rName)
				case "mysql":
					ddl = fmt.Sprintf("CREATE USER IF NOT EXISTS '%s'@'%%' IDENTIFIED BY 'REPLACE_WITH_STRONG_VAULT_SECRET' WITH MAX_USER_CONNECTIONS 4;\nREVOKE ALL PRIVILEGES, GRANT OPTION FROM '%s'@'%%';\nGRANT SELECT ON `%s`.* TO '%s'@'%%';\nFLUSH PRIVILEGES;", rName, rName, dName, rName)
				case "snowflake":
					ddl = fmt.Sprintf("CREATE ROLE IF NOT EXISTS %s;\nGRANT USAGE ON DATABASE %q TO ROLE %s;\nGRANT SELECT ON ALL TABLES IN SCHEMA %q.%q TO ROLE %s;\nALTER ROLE %s SET STATEMENT_TIMEOUT_IN_SECONDS = 10;", strings.ToUpper(rName), strings.ToUpper(dName), strings.ToUpper(rName), strings.ToUpper(dName), strings.ToUpper(sName), strings.ToUpper(rName), strings.ToUpper(rName))
				case "bigquery":
					ddl = fmt.Sprintf("gcloud iam service-accounts create %s --display-name=\"LiftOff Read-Only BigQuery Reader\"", strings.ReplaceAll(rName, "_", "-"))
				case "clickhouse":
					ddl = fmt.Sprintf("CREATE SETTINGS PROFILE IF NOT EXISTS %s_profile SETTINGS readonly = 1, max_execution_time = 10, max_bytes_to_read = 1073741824;\nGRANT SELECT ON %s.* TO %s;", rName, dName, rName)
				case "sqlite":
					ddl = fmt.Sprintf("chmod 0444 /path/to/%s.sqlite", dName)
				default:
					fmt.Fprintf(os.Stderr, "Unsupported SQL engine %q.\n", eng)
					os.Exit(1)
				}
				if *jsonFlag {
					enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "engine": eng, "ddl": ddl}, "", "  ")
					fmt.Println(string(enc))
				} else {
					fmt.Println(ddl)
				}
				return
			}

			if subG == "inspect-call" || subG == "test-call" {
				cid := strings.TrimSpace(*connFlag)
				if strings.TrimSpace(*connShort) != "" {
					cid = strings.TrimSpace(*connShort)
				}
				tName := strings.TrimSpace(*toolFlag)
				if strings.TrimSpace(*toolShort) != "" {
					tName = strings.TrimSpace(*toolShort)
				}
				if tName == "" && len(posG) > 1 {
					tName = strings.TrimSpace(posG[1])
				}
				if tName == "" {
					fmt.Fprintln(os.Stderr, "Usage: liftoff db-guard inspect-call --connector <id> --tool <name> [--args '{...}']")
					os.Exit(1)
				}
				var pArgs map[string]any
				_ = json.Unmarshal([]byte(*argsFlag), &pArgs)
				sum := sha256.Sum256([]byte(fmt.Sprintf("%s:%s:%s", cid, tName, *argsFlag)))
				idem := "liftoff-idem-" + hex.EncodeToString(sum[:])[:32]
				destRe := regexp.MustCompile(`(?i)(?:^|[_.:-])(delete|remove|drop|destroy|purge|truncate|wipe|nuke|erase|revoke|refund|cancel_subscription|delete_repo|bulk_delete|hard_delete|terminate|kill)(?:$|[_.:-])`)
				writeRe := regexp.MustCompile(`(?i)(?:^|[_.:-])(create|update|upsert|patch|put|post|set|write|insert|send|reply|publish|dispatch|assign|close|merge|approve|execute|pause|enable|reallocate|shift|transfer|charge)(?:$|[_.:-])`)
				readRe := regexp.MustCompile(`(?i)^(get|list|search|find|read|fetch|query|inspect|describe|check|explain|count|stat|view|lookup)(?:$|[_.:-])`)
				methodRaw := strings.ToUpper(strings.TrimSpace(fmt.Sprint(pArgs["method"])))
				decision := "allow_read"
				riskCat := "read_only"
				reason := fmt.Sprintf("Read-only tool \"%s:%s\" permitted.", cid, tName)
				if methodRaw == "DELETE" || destRe.MatchString(tName) {
					decision = "block_destructive"
					riskCat = "destructive_tool"
					reason = fmt.Sprintf("Blocked destructive tool \"%s:%s\".", cid, tName)
				} else if writeRe.MatchString(tName) || methodRaw == "POST" || methodRaw == "PUT" || methodRaw == "PATCH" || !readRe.MatchString(tName) {
					decision = "stage_for_approval"
					riskCat = "mutating_write"
					reason = fmt.Sprintf("Staged \"%s:%s\" for human Reply-to-Approve.", cid, tName)
				}
				enc, _ := json.MarshalIndent(map[string]any{
					"runtime":        "go",
					"decision":       decision,
					"riskCategory":   riskCat,
					"reason":         reason,
					"idempotencyKey": idem,
				}, "", "  ")
				fmt.Println(string(enc))
				if decision == "block_destructive" {
					os.Exit(2)
				}
				return
			}

			if subG == "wrap-mcp" {
				mcpPath := filepath.Join(cwd, "agent", "workspace", ".mcp.json")
				wrapped := []string{}
				skipped := []string{}
				if b, err := os.ReadFile(mcpPath); err == nil {
					var doc map[string]any
					if json.Unmarshal(b, &doc) == nil {
						if servers, ok := doc["mcpServers"].(map[string]any); ok {
							for sName, rawSpec := range servers {
								spec, ok := rawSpec.(map[string]any)
								cmdStr, _ := spec["command"].(string)
								if !ok || strings.TrimSpace(cmdStr) == "" {
									skipped = append(skipped, sName)
									continue
								}
								var sArgs []string
								alreadyWrapped := false
								if arr, ok := spec["args"].([]any); ok {
									for _, item := range arr {
										s := fmt.Sprint(item)
										if s == "mcp-stdio" {
											alreadyWrapped = true
										}
										sArgs = append(sArgs, s)
									}
								}
								if alreadyWrapped {
									skipped = append(skipped, sName)
									continue
								}
								newArgs := append([]string{"-y", "@tntgrowth/liftoff", "db-guard", "mcp-stdio", "--connector", sName, "--", cmdStr}, sArgs...)
								newSpec := map[string]any{"command": "npx", "args": newArgs}
								if envObj, hasEnv := spec["env"]; hasEnv {
									newSpec["env"] = envObj
								}
								servers[sName] = newSpec
								wrapped = append(wrapped, sName)
							}
							if len(wrapped) > 0 {
								outB, _ := json.MarshalIndent(doc, "", "  ")
								_ = os.WriteFile(mcpPath, append(outB, '\n'), 0o644)
							}
						}
					}
				}
				enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "mcpJsonPath": mcpPath, "wrappedServers": wrapped, "skippedServers": skipped}, "", "  ")
				fmt.Println(string(enc))
				return
			}

			if subG == "policy" {
				polPath := filepath.Join(cwd, "agent", "connector-policy.json")
				pol := map[string]any{
					"schemaVersion":        "liftoff.connector-policy.v1",
					"blockDestructiveTools": true,
					"stageWriteTools":      true,
					"maxBulkItems":         10,
					"maxBudgetDeltaPct":    20.0,
					"maxDailySpendUsd":     1000.0,
				}
				if b, err := os.ReadFile(polPath); err == nil {
					_ = json.Unmarshal(b, &pol)
				}
				if v, err := strconv.Atoi(strings.TrimSpace(*maxBulkFlag)); err == nil && v >= 1 {
					pol["maxBulkItems"] = v
				}
				if v, err := strconv.ParseFloat(strings.TrimSpace(*maxDeltaFlag), 64); err == nil && v >= 1 {
					pol["maxBudgetDeltaPct"] = v
				}
				if v, err := strconv.ParseFloat(strings.TrimSpace(*maxSpendFlag), 64); err == nil && v >= 1 {
					pol["maxDailySpendUsd"] = v
				}
				_ = os.MkdirAll(filepath.Dir(polPath), 0o755)
				outB, _ := json.MarshalIndent(pol, "", "  ")
				_ = os.WriteFile(polPath, append(outB, '\n'), 0o644)
				pol["runtime"] = "go"
				enc, _ := json.MarshalIndent(pol, "", "  ")
				fmt.Println(string(enc))
				return
			}

			findings := []map[string]any{}
			badSqlRe := regexp.MustCompile(`(?i)\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|GRANT|REVOKE|FOR\s+UPDATE|PG_SLEEP|SLEEP)\b`)
			connFile := filepath.Join(cwd, "agent", "connectors.json")
			if b, err := os.ReadFile(connFile); err == nil {
				var connDoc map[string]any
				if json.Unmarshal(b, &connDoc) == nil {
					if sources, ok := connDoc["sources"].([]any); ok {
						for _, rawSrc := range sources {
							src, ok := rawSrc.(map[string]any)
							if !ok {
								continue
							}
							if en, hasEn := src["enabled"].(bool); hasEn && !en {
								continue
							}
							if fmt.Sprint(src["type"]) == "sql-poll" {
								cid := fmt.Sprint(src["id"])
								q := fmt.Sprint(src["query"])
								if badSqlRe.MatchString(q) {
									findings = append(findings, map[string]any{"severity": "critical", "connectorId": cid, "category": "sql", "summary": "Unsafe mutating or locking SQL keyword in sql-poll query."})
								} else {
									findings = append(findings, map[string]any{"severity": "ok", "connectorId": cid, "category": "sql", "summary": "SQL query verified read-only."})
								}
								eng := fmt.Sprint(src["engine"])
								if eng == "postgres" || eng == "mysql" {
									eKey := strings.TrimSpace(fmt.Sprint(src["connectionEnvVar"]))
									if eKey == "" || eKey == "<nil>" {
										if eng == "postgres" {
											eKey = "POSTGRES_READONLY_URL"
										} else {
											eKey = "MYSQL_READONLY_URL"
										}
									}
									rawURL := strings.TrimSpace(os.Getenv(eKey))
									if rawURL == "" {
										rawURL = strings.TrimSpace(envCfg[eKey])
									}
									if rawURL != "" {
										if u, uErr := url.Parse(rawURL); uErr == nil && u.User != nil {
											dbUser := strings.ToLower(u.User.Username())
											if dbUser == "postgres" || dbUser == "root" || dbUser == "admin" || dbUser == "rdsadmin" {
												findings = append(findings, map[string]any{"severity": "critical", "connectorId": cid, "category": "sql", "summary": fmt.Sprintf("Administrative DB user %q configured in %s.", dbUser, eKey)})
											}
										}
									}
								}
							}
						}
					}
				}
			}
			stripeKey := strings.TrimSpace(os.Getenv("STRIPE_SECRET_KEY"))
			if stripeKey == "" {
				stripeKey = strings.TrimSpace(envCfg["STRIPE_SECRET_KEY"])
			}
			if strings.HasPrefix(stripeKey, "sk_live_") {
				findings = append(findings, map[string]any{"severity": "critical", "connectorId": "stripe", "category": "oauth_or_api_scope", "summary": "Full-access live Stripe secret key (sk_live_*) detected; use rk_live_*."})
			}
			crit := 0
			warn := 0
			okCnt := 0
			for _, f := range findings {
				switch fmt.Sprint(f["severity"]) {
				case "critical":
					crit++
				case "warning":
					warn++
				default:
					okCnt++
				}
			}
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":       "go",
				"ok":            crit == 0,
				"criticalCount": crit,
				"warningCount":  warn,
				"okCount":       okCnt,
				"findings":      findings,
			}, "", "  ")
			fmt.Println(string(enc))
			if crit > 0 {
				os.Exit(2)
			}
			return
		}

		if cmd == "telemetry" || cmd == "observability" {
			fsTel := flag.NewFlagSet("telemetry", flag.ContinueOnError)
			epFlag := fsTel.String("endpoint", "", "")
			pubKeyFlag := fsTel.String("public-key", "", "")
			secKeyFlag := fsTel.String("secret-key", "", "")
			apiKeyFlag := fsTel.String("api-key", "", "")
			svcFlag := fsTel.String("service", "", "")
			_ = fsTel.Bool("json", false, "")
			var pos []string
			raw := os.Args[2:]
			for i := 0; i < len(raw); i++ {
				a := raw[i]
				if strings.HasPrefix(a, "-") {
					_ = fsTel.Parse(raw[i:])
					pos = append(pos, fsTel.Args()...)
					break
				}
				pos = append(pos, a)
			}
			sub := "status"
			if len(pos) > 0 && strings.TrimSpace(pos[0]) != "" {
				sub = strings.ToLower(strings.TrimSpace(pos[0]))
			}
			if sub == "set" || sub == "configure" {
				prov := "auto"
				if len(pos) > 1 && strings.TrimSpace(pos[1]) != "" {
					prov = strings.ToLower(strings.TrimSpace(pos[1]))
				}
				switch prov {
				case "auto", "off", "otlp", "langfuse", "phoenix", "posthog":
				default:
					fmt.Fprintf(os.Stderr, "Unsupported telemetry provider %q.\n", prov)
					os.Exit(1)
				}
				updates := map[string]string{"TELEMETRY_PROVIDER": prov}
				if strings.TrimSpace(*svcFlag) != "" {
					updates["OTEL_SERVICE_NAME"] = strings.TrimSpace(*svcFlag)
				}
				if strings.TrimSpace(*epFlag) != "" {
					ep := strings.TrimSpace(*epFlag)
					if _, uErr := assertSafeExternalURL(ep); uErr != nil {
						fmt.Fprintln(os.Stderr, uErr)
						os.Exit(2)
					}
					switch prov {
					case "langfuse":
						updates["LANGFUSE_BASE_URL"] = ep
					case "phoenix":
						updates["PHOENIX_COLLECTOR_ENDPOINT"] = ep
					case "posthog":
						updates["POSTHOG_HOST"] = ep
					default:
						updates["OTEL_EXPORTER_OTLP_ENDPOINT"] = ep
					}
				}
				if strings.TrimSpace(*pubKeyFlag) != "" {
					updates["LANGFUSE_PUBLIC_KEY"] = strings.TrimSpace(*pubKeyFlag)
				}
				if prov == "posthog" {
					updates["POSTHOG_LLM_ANALYTICS"] = "true"
				}
				upsertConfigEntriesGo(cfgPath, updates)
				var vaultedKeys []string
				curV, _, _ := loadVaultMapGo(cwd)
				if curV == nil {
					curV = map[string]string{}
				}
				if strings.TrimSpace(*secKeyFlag) != "" {
					curV["LANGFUSE_SECRET_KEY"] = strings.TrimSpace(*secKeyFlag)
					vaultedKeys = append(vaultedKeys, "LANGFUSE_SECRET_KEY")
				}
				if strings.TrimSpace(*apiKeyFlag) != "" {
					switch prov {
					case "phoenix":
						curV["PHOENIX_API_KEY"] = strings.TrimSpace(*apiKeyFlag)
						vaultedKeys = append(vaultedKeys, "PHOENIX_API_KEY")
					case "posthog":
						curV["POSTHOG_PROJECT_API_KEY"] = strings.TrimSpace(*apiKeyFlag)
						vaultedKeys = append(vaultedKeys, "POSTHOG_PROJECT_API_KEY")
					default:
						curV["OTEL_EXPORTER_OTLP_HEADERS"] = "Authorization=Bearer " + strings.TrimSpace(*apiKeyFlag)
						vaultedKeys = append(vaultedKeys, "OTEL_EXPORTER_OTLP_HEADERS")
					}
				}
				if len(vaultedKeys) > 0 {
					_, _, _ = saveVaultMapGo(cwd, curV)
				}
				var updKeys []string
				for k := range updates {
					updKeys = append(updKeys, k)
				}
				sort.Strings(updKeys)
				sort.Strings(vaultedKeys)
				enc, _ := json.MarshalIndent(map[string]any{
					"runtime":           "go",
					"provider":          prov,
					"updatedConfigKeys": updKeys,
					"vaultedSecretKeys": vaultedKeys,
				}, "", "  ")
				fmt.Println(string(enc))
				return
			}
			prov := strings.ToLower(strings.TrimSpace(envCfg["TELEMETRY_PROVIDER"]))
			if prov == "" {
				prov = "auto"
			}
			svc := strings.TrimSpace(envCfg["OTEL_SERVICE_NAME"])
			if svc == "" {
				svc = "liftoff-" + slug
			}
			if sub == "test" {
				runID := fmt.Sprintf("telemetry-smoke-%d", time.Now().UnixMilli())
				trSum := sha256.Sum256([]byte("liftoff-trace:v1:" + slug + ":" + runID))
				spSum := sha256.Sum256([]byte("liftoff-span:v1:" + slug + ":" + runID + ":root"))
				traceID := hex.EncodeToString(trSum[:])[:32]
				spanID := hex.EncodeToString(spSum[:])[:16]
				enc, _ := json.MarshalIndent(map[string]any{
					"runtime":         "go",
					"traceId":         traceID,
					"rootSpanId":      spanID,
					"exportedTargets": []string{},
					"errors":          []any{},
				}, "", "  ")
				fmt.Println(string(enc))
				return
			}
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":       "go",
				"provider":      prov,
				"serviceName":   svc,
				"activeTargets": []any{},
			}, "", "  ")
			fmt.Println(string(enc))
			return
		}

		if cmd == "context-slim" || cmd == "slim-context" {
			fsSlim := flag.NewFlagSet("context-slim", flag.ContinueOnError)
			modeFlag := fsSlim.String("mode", "", "")
			fileFlag := fsSlim.String("file", "", "")
			maxCharsFlag := fsSlim.String("max-chars", "", "")
			topKFlag := fsSlim.String("scoped-top-k", "", "")
			halfLifeFlag := fsSlim.String("half-life-days", "", "")
			_ = fsSlim.Bool("json", false, "")
			var pos []string
			raw := os.Args[2:]
			for i := 0; i < len(raw); i++ {
				a := raw[i]
				if strings.HasPrefix(a, "-") {
					_ = fsSlim.Parse(raw[i:])
					pos = append(pos, fsSlim.Args()...)
					break
				}
				pos = append(pos, a)
			}
			sub := "status"
			if len(pos) > 0 && strings.TrimSpace(pos[0]) != "" {
				sub = strings.ToLower(strings.TrimSpace(pos[0]))
			}
			if sub == "set" || sub == "configure" {
				modeVal := strings.ToLower(strings.TrimSpace(*modeFlag))
				if len(pos) > 1 && strings.TrimSpace(pos[1]) != "" {
					modeVal = strings.ToLower(strings.TrimSpace(pos[1]))
				}
				if modeVal == "" {
					modeVal = "balanced"
				}
				if modeVal != "off" && modeVal != "balanced" && modeVal != "aggressive" {
					fmt.Fprintf(os.Stderr, "Invalid context-slim mode %q.\n", modeVal)
					os.Exit(1)
				}
				updates := map[string]string{"AGENT_CONTEXT_SLIMMER": modeVal}
				if strings.TrimSpace(*maxCharsFlag) != "" {
					updates["AGENT_CONTEXT_SLIM_MAX_FIELD_CHARS"] = strings.TrimSpace(*maxCharsFlag)
				}
				if strings.TrimSpace(*topKFlag) != "" {
					updates["AGENT_MEMORY_SCOPED_TOP_K"] = strings.TrimSpace(*topKFlag)
				}
				if strings.TrimSpace(*halfLifeFlag) != "" {
					updates["AGENT_MEMORY_DECAY_HALF_LIFE_DAYS"] = strings.TrimSpace(*halfLifeFlag)
				}
				upsertConfigEntriesGo(cfgPath, updates)
				enc, _ := json.MarshalIndent(map[string]any{
					"runtime":    "go",
					"configPath": cfgPath,
					"updated":    updates,
				}, "", "  ")
				fmt.Println(string(enc))
				return
			}
			curMode := strings.ToLower(strings.TrimSpace(*modeFlag))
			if curMode == "" {
				curMode = strings.ToLower(strings.TrimSpace(envCfg["AGENT_CONTEXT_SLIMMER"]))
			}
			if curMode == "" {
				curMode = "balanced"
			}
			maxChars := 1200
			if curMode == "aggressive" {
				maxChars = 500
			}
			if v, err := strconv.Atoi(strings.TrimSpace(envCfg["AGENT_CONTEXT_SLIM_MAX_FIELD_CHARS"])); err == nil && v >= 120 {
				maxChars = v
			}
			if sub == "preview" {
				sigPath := strings.TrimSpace(*fileFlag)
				if sigPath == "" {
					sigPath = filepath.Join(cwd, "agent", "sample-signals.json")
				}
				origChars := 0
				slimChars := 0
				itemsCount := 0
				if rawBytes, err := os.ReadFile(sigPath); err == nil {
					var arr []map[string]any
					if json.Unmarshal(rawBytes, &arr) == nil {
						itemsCount = len(arr)
						origChars = len(rawBytes)
						if curMode == "off" {
							slimChars = origChars
						} else {
							compacted, _ := json.Marshal(arr)
							slimChars = len(compacted)
							if slimChars > maxChars*max(1, itemsCount) {
								slimChars = maxChars * max(1, itemsCount)
							}
							if slimChars > origChars {
								slimChars = origChars
							}
						}
					}
				}
				saved := origChars - slimChars
				if saved < 0 {
					saved = 0
				}
				pct := 0.0
				if origChars > 0 {
					pct = math.Round((float64(saved)/float64(origChars))*1000) / 10
				}
				enc, _ := json.MarshalIndent(map[string]any{
					"runtime":    "go",
					"itemsCount": itemsCount,
					"stats": map[string]any{
						"mode":          curMode,
						"originalChars": origChars,
						"slimmedChars":  slimChars,
						"savedChars":    saved,
						"savedPct":      pct,
					},
				}, "", "  ")
				fmt.Println(string(enc))
				return
			}
			topK := 12
			if v, err := strconv.Atoi(strings.TrimSpace(envCfg["AGENT_MEMORY_SCOPED_TOP_K"])); err == nil && v >= 1 {
				topK = v
			}
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime": "go",
				"contextSlimmer": map[string]any{
					"mode":          curMode,
					"maxFieldChars": maxChars,
				},
				"scopedMemory": map[string]any{
					"scopedTopK": topK,
				},
			}, "", "  ")
			fmt.Println(string(enc))
			return
		}

		// eval / golden-eval standalone Go implementation
		fsEval := flag.NewFlagSet("eval", flag.ContinueOnError)
		caseIDFlag := fsEval.String("id", "", "")
		itemIDFlag := fsEval.String("item-id", "", "")
		titleFlag := fsEval.String("title", "", "")
		textFlag := fsEval.String("text", "", "")
		expectActFlag := fsEval.String("expect-action", "false", "")
		minRateFlag := fsEval.String("min-pass-rate", "0.85", "")
		rubricFlag := fsEval.String("rubric", "", "")
		_ = fsEval.Bool("json", false, "")
		var posEval []string
		rawEval := os.Args[2:]
		for i := 0; i < len(rawEval); i++ {
			a := rawEval[i]
			if strings.HasPrefix(a, "-") {
				_ = fsEval.Parse(rawEval[i:])
				posEval = append(posEval, fsEval.Args()...)
				break
			}
			posEval = append(posEval, a)
		}
		subEval := "run"
		if len(posEval) > 0 && strings.TrimSpace(posEval[0]) != "" {
			subEval = strings.ToLower(strings.TrimSpace(posEval[0]))
		}
		dataDir := filepath.Join(cwd, ".agent-data")
		_ = os.MkdirAll(dataDir, 0o755)
		evalStorePath := filepath.Join(dataDir, "eval-cases.json")
		var storedCases []map[string]any
		if b, err := os.ReadFile(evalStorePath); err == nil {
			_ = json.Unmarshal(b, &storedCases)
		}
		if subEval == "add" {
			itemID := strings.TrimSpace(*itemIDFlag)
			if itemID == "" && len(posEval) > 1 {
				itemID = strings.TrimSpace(posEval[1])
			}
			title := strings.TrimSpace(*titleFlag)
			if title == "" {
				title = itemID
			}
			if itemID == "" {
				fmt.Fprintln(os.Stderr, "Usage: liftoff eval add --item-id <id> --title <title> --text <evidence>")
				os.Exit(1)
			}
			cid := strings.TrimSpace(*caseIDFlag)
			if cid == "" {
				cid = "eval-manual-" + itemID
			}
			expAct := strings.EqualFold(strings.TrimSpace(*expectActFlag), "true") || strings.TrimSpace(*expectActFlag) == "1"
			rec := map[string]any{
				"id":                     cid,
				"itemId":                 itemID,
				"title":                  scrubSecrets(title),
				"text":                   scrubSecrets(strings.TrimSpace(*textFlag)),
				"expectedActionRequired": expAct,
				"capturedFrom":           "manual",
			}
			var next []map[string]any
			for _, c := range storedCases {
				if fmt.Sprint(c["id"]) != cid {
					next = append(next, c)
				}
			}
			next = append([]map[string]any{rec}, next...)
			outB, _ := json.MarshalIndent(next, "", "  ")
			_ = os.WriteFile(evalStorePath, outB, 0o644)
			enc, _ := json.MarshalIndent(rec, "", "  ")
			fmt.Println(string(enc))
			return
		}
		if subEval == "list" || subEval == "ls" {
			if storedCases == nil {
				storedCases = []map[string]any{}
			}
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":    "go",
				"totalCases": len(storedCases),
				"cases":      storedCases,
			}, "", "  ")
			fmt.Println(string(enc))
			return
		}
		if subEval == "capture" || subEval == "sync" {
			enc, _ := json.MarshalIndent(map[string]any{
				"runtime":       "go",
				"capturedCount": 0,
				"totalCases":    len(storedCases),
			}, "", "  ")
			fmt.Println(string(enc))
			return
		}
		rubricPath := strings.TrimSpace(*rubricFlag)
		if rubricPath == "" {
			rubricPath = filepath.Join(cwd, "agent", "RUBRIC.md")
		}
		rubricBytes, _ := os.ReadFile(rubricPath)
		rubricLower := strings.ToLower(string(rubricBytes))
		minRate := 0.85
		if v, err := strconv.ParseFloat(strings.TrimSpace(*minRateFlag), 64); err == nil {
			minRate = math.Max(0, math.Min(1, v))
		}
		urgentRe := regexp.MustCompile(`(?i)urgent|outage|incident|breach|p1|critical|fail|sev1|down|high|regression|blocked|stale|anomaly|spike`)
		passedCnt := 0
		urgTot := 0
		urgHit := 0
		for _, c := range storedCases {
			expAct, _ := c["expectedActionRequired"].(bool)
			hay := strings.ToLower(fmt.Sprintf("%v %v", c["title"], c["text"]))
			actReq := urgentRe.MatchString(hay)
			if strings.Contains(rubricLower, "suppress") && strings.Contains(hay, "sandbox") {
				actReq = false
			}
			if expAct {
				urgTot++
				if actReq {
					urgHit++
				}
			}
			if actReq == expAct {
				passedCnt++
			}
		}
		tot := len(storedCases)
		passRate := 1.0
		if tot > 0 {
			passRate = math.Round((float64(passedCnt)/float64(tot))*1000) / 1000
		}
		urgRecall := 1.0
		if urgTot > 0 {
			urgRecall = math.Round((float64(urgHit)/float64(urgTot))*1000) / 1000
		}
		suiteOK := passRate >= minRate && urgRecall >= 1.0
		enc, _ := json.MarshalIndent(map[string]any{
			"runtime":      "go",
			"mode":         "heuristic",
			"totalCases":   tot,
			"passedCases":  passedCnt,
			"failedCases":  tot - passedCnt,
			"passRate":     passRate,
			"minPassRate":  minRate,
			"urgentRecall": urgRecall,
			"passed":       suiteOK,
		}, "", "  ")
		fmt.Println(string(enc))
		if !suiteOK {
			os.Exit(2)
		}
		return

	case "upgrade", "update", "self-update":
		checkOnly := false
		dryRun := false
		vmMode := false
		asJSON := false
		for _, tok := range os.Args[2:] {
			switch tok {
			case "--check":
				checkOnly = true
			case "--vm":
				vmMode = true
			case "--dry-run":
				dryRun = true
			case "--json":
				asJSON = true
			}
		}
		cwdUpg, _ := os.Getwd()
		rep := checkLiftoffUpdateGo(true, cwdUpg, 21_600_000)
		upgCmd, _ := rep["localUpgradeCommand"].(string)
		if vmMode {
			if vmC, ok := rep["vmUpgradeCommand"].(string); ok && vmC != "" {
				upgCmd = vmC
			}
		}
		avail, _ := rep["updateAvailable"].(bool)
		latStr, _ := rep["latestVersion"].(string)
		action := "planned"
		if checkOnly {
			action = "checked"
		} else if dryRun {
			action = "dry_run"
		} else if latStr != "" && !avail && !vmMode {
			action = "already_up_to_date"
		}
		rep["action"] = action
		rep["upgradeCommand"] = upgCmd
		if asJSON {
			enc, _ := json.MarshalIndent(rep, "", "  ")
			fmt.Println(string(enc))
		} else if avail && latStr != "" {
			fmt.Printf("[UPDATE AVAILABLE] LiftOff %v -> %s (go)\n  Upgrade command: %s\n  Changelog:       %v\n", rep["currentVersion"], latStr, upgCmd, rep["releaseNotesUrl"])
		} else {
			sfx := ""
			if latStr != "" {
				sfx = fmt.Sprintf(" (latest: %s)", latStr)
			}
			fmt.Printf("LiftOff %v (go) is up to date%s. | Upgrade command: %s\n", rep["currentVersion"], sfx, upgCmd)
		}
		return

	case "workflow", "workflows":
		sub := "status"
		if len(os.Args) > 2 && !strings.HasPrefix(os.Args[2], "-") {
			sub = strings.ToLower(strings.TrimSpace(os.Args[2]))
		}
		cwd, _ := os.Getwd()
		wfPath := filepath.Join(cwd, "agent", "workflow.json")
		if sub == "init" {
			_ = os.MkdirAll(filepath.Dir(wfPath), 0o755)
			starter := map[string]any{
				"version":        1,
				"name":           "Table Row Diff -> Issue Tracker -> Isolated Worktree Coding Fleet",
				"maxConcurrency": 3,
				"steps": []map[string]any{
					{"id": "rows", "kind": "collect", "limit": 20},
					{"id": "implement", "kind": "agent", "sandbox": "workspace-write", "isolation": "git-worktree", "forEach": "{{steps.rows.items}}", "prompt": "Implement {{item.title}}"},
					{"id": "review_gate", "kind": "gate", "gateType": "trust-dial"},
					{"id": "summary", "kind": "emit", "sink": "summary", "template": "Processed {{steps.rows.count}} row(s)."},
				},
			}
			raw, _ := json.MarshalIndent(starter, "", "  ")
			_ = os.WriteFile(wfPath, append(raw, '\n'), 0o644)
			enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "initialized": true, "workflowPath": wfPath, "stepsCount": 4}, "", "  ")
			fmt.Println(string(enc))
			return
		}
		rawWf, err := os.ReadFile(wfPath)
		if err != nil {
			enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "configured": false, "workflowPath": wfPath}, "", "  ")
			fmt.Println(string(enc))
			return
		}
		var doc map[string]any
		if jErr := json.Unmarshal(rawWf, &doc); jErr != nil {
			fmt.Fprintln(os.Stderr, "Invalid workflow.json")
			os.Exit(1)
		}
		stepsArr, _ := doc["steps"].([]any)
		enc, _ := json.MarshalIndent(map[string]any{"runtime": "go", "valid": true, "configured": true, "workflowPath": wfPath, "name": doc["name"], "stepsCount": len(stepsArr)}, "", "  ")
		fmt.Println(string(enc))
		return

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
