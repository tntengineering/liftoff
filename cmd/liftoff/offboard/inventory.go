package offboard

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"io"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

type agent struct {
	Name     string   `json:"name"`
	Dir      string   `json:"dir"`
	Slug     string   `json:"slug"`
	Host     string   `json:"host"`
	Provider string   `json:"provider"`
	Shared   []string `json:"shared"`
	Scopes   []string `json:"scopes"`
	Note     string   `json:"note"`

	raw, identity, ip, project, region, zone, vm, bucket, app, group, aws string
	configured, externalS3                                                bool
	aliases                                                               []string
}

type fleet struct {
	path     string
	registry map[string]any
	agents   []*agent
}

func decode(data []byte, dst any) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	if !utf8.Valid(data) || decoder.Decode(dst) != nil || decoder.Decode(new(any)) != io.EOF {
		return errors.New("Invalid JSON.")
	}
	return nil
}

func readRegistry(path string) (map[string]any, error) {
	bad := errors.New("Cannot read the fleet registry. Restore agents.json before making changes.")
	reg := map[string]any{}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return map[string]any{"agents": []any{}, "removed": []any{}}, nil
	}
	if err != nil || decode(data, &reg) != nil {
		return nil, bad
	}
	entries, ok := reg["agents"].([]any)
	if !ok {
		return nil, bad
	}
	for _, entry := range entries {
		row, ok := entry.(map[string]any)
		if !ok {
			return nil, bad
		}
		for _, key := range []string{"repoDir", "slug", "name", "addedAt", "updatedAt"} {
			value, ok := row[key].(string)
			if !ok || key == "repoDir" && !filepath.IsAbs(value) {
				return nil, bad
			}
		}
	}
	if _, ok := reg["removed"]; !ok {
		reg["removed"] = []any{}
	}
	removed, ok := reg["removed"].([]any)
	if !ok {
		return nil, bad
	}
	for _, d := range removed {
		if dir, ok := d.(string); !ok || !filepath.IsAbs(dir) {
			return nil, bad
		}
	}
	return reg, nil
}

func identity(path string) (string, error) {
	real, err := filepath.EvalSymlinks(path)
	if errors.Is(err, os.ErrNotExist) {
		return filepath.Clean(path), nil
	}
	return real, err
}

func (f *fleet) hide(selected *agent) error {
	keep := []any{}
	for _, item := range f.registry["agents"].([]any) {
		id, err := identity(item.(map[string]any)["repoDir"].(string))
		if err != nil {
			return err
		}
		if id != selected.identity {
			keep = append(keep, item)
		}
	}
	f.registry["agents"] = keep
	f.registry["removed"] = append(f.registry["removed"].([]any), selected.Dir)
	parent := filepath.Dir(f.path)
	if err := os.MkdirAll(parent, 0700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(parent, ".agents-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	writeErr := json.NewEncoder(tmp).Encode(f.registry)
	if err := tmp.Close(); err != nil {
		return err
	}
	if writeErr != nil {
		return writeErr
	}
	return os.Rename(tmp.Name(), f.path)
}

func clean(s string) string {
	return strings.Map(func(c rune) rune {
		if unicode.IsControl(c) {
			return -1
		}
		return c
	}, s)
}

func config(raw string) map[string]string {
	env := map[string]string{}
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "#") {
			continue
		}
		key, val, ok := strings.Cut(strings.TrimSpace(strings.TrimPrefix(line, "export ")), "=")
		key, val = strings.TrimSpace(key), strings.TrimSpace(val)
		if !ok || key == "" {
			continue
		}
		if len(val) >= 2 && (val[0] == '"' || val[0] == '\'') && val[len(val)-1] == val[0] {
			val = val[1 : len(val)-1]
		}
		env[key] = val
	}
	return env
}

func matches(pattern, value string) bool {
	ok, _ := regexp.MatchString(pattern, value)
	return ok
}

func identifier(s string) bool { return matches(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`, s) }

func describe(dir, id string) (*agent, error) {
	data, err := os.ReadFile(filepath.Join(dir, "agent.config.env"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	env := config(string(data))
	a := &agent{Dir: dir, identity: id, raw: string(data), configured: env["AGENT_SLUG"] != "", Shared: []string{}, Scopes: []string{"remove"}}
	a.Slug = cmp.Or(env["AGENT_SLUG"], filepath.Base(dir))
	a.Name = clean(cmp.Or(env["AGENT_NAME"], a.Slug))
	a.project = env["GCP_PROJECT_ID"]
	if a.project == "your-gcp-project-id" {
		a.project = ""
	}
	host := strings.ToLower(env["DEPLOY_SSH_HOST"])
	a.ip = strings.TrimSuffix(strings.TrimPrefix(host[strings.LastIndex(host, "@")+1:], "["), "]")
	fallback := "local"
	if a.ip != "" {
		fallback = "ssh"
	} else if a.project != "" {
		fallback = "gcp"
	}
	a.Provider = strings.ToLower(cmp.Or(env["VPS_PROVIDER"], env["HOST_PROVIDER"], env["DEPLOY_TARGET"], fallback))
	if a.Provider == "gcp" && a.project == "" {
		a.Provider = fallback
	}
	if a.Provider == "lightsail" {
		a.Provider = "aws"
	}
	a.region = cmp.Or(env["GCP_REGION"], "us-east1")
	a.zone = cmp.Or(env["GCP_ZONE"], a.region+"-b")
	a.vm = a.Slug + "-runner"
	a.bucket = env["S3_BUCKET"]
	switch a.Provider {
	case "gcp":
		a.vm = cmp.Or(env["GCE_INSTANCE_NAME"], a.vm)
		a.bucket = cmp.Or(env["GCS_BUCKET"], a.project+"-"+a.Slug)
	case "linode", "hetzner":
		a.vm = "liftoff-" + a.Slug
	}
	a.app = cmp.Or(env["FLY_APP"], env["FLY_APP_NAME"])
	a.group = env["AZURE_RESOURCE_GROUP"]
	a.aws = cmp.Or(env["AWS_REGION"], env["S3_REGION"])
	a.externalS3 = env["S3_ENDPOINT"] != "" && !matches(`^https://s3[.-][\w-]+\.amazonaws\.com$`, env["S3_ENDPOINT"])
	gce := strings.Join([]string{a.project, a.zone, a.vm}, "/")
	if a.ip != "" {
		a.aliases = append(a.aliases, a.ip)
	}
	if a.project != "" {
		a.aliases = append(a.aliases, gce)
	}
	if a.app != "" {
		a.aliases = append(a.aliases, "fly/"+a.app)
	}
	if a.Provider == "aws" {
		a.aliases = append(a.aliases, "aws/"+cmp.Or(a.aws, "undefined")+"/"+a.vm)
	}
	if a.group != "" {
		a.aliases = append(a.aliases, "azure/"+a.group+"/"+a.vm)
	}
	a.Host = clean(cmp.Or(a.app, a.ip, a.Provider))
	if a.Provider == "gcp" {
		a.Host = clean(gce)
	}
	return a, nil
}

func (a *agent) classify(all []*agent) {
	ownBucket := true
	for _, peer := range all {
		if peer == a {
			continue
		}
		if peer.bucket == a.bucket {
			ownBucket = false
		}
		for _, alias := range peer.aliases {
			if slices.Contains(a.aliases, alias) {
				a.Shared = append(a.Shared, peer.Name)
				break
			}
		}
	}
	if len(a.Shared) > 0 {
		a.Note = "Shared with " + strings.Join(a.Shared, ", ") + ". Keep the server and remove only this agent from the list."
		return
	}
	a.Note = "Automatic deletion unavailable. Open the hosting account, verify the server and its other users, then remove it there."
	if a.Provider == "local" {
		a.Note = "No registered cloud server."
	}
	if !a.configured || !identifier(a.Slug) || !identifier(a.vm) {
		return
	}
	gce := a.Provider == "gcp" && a.ip == "" && a.vm == a.Slug+"-runner" && identifier(a.project) && identifier(a.zone) && identifier(a.region)
	aws := a.Provider == "aws" && identifier(a.aws)
	_, err := netip.ParseAddr(a.ip)
	byIP := err == nil && (slices.Contains([]string{"digitalocean", "linode", "hetzner"}, a.Provider) || aws || a.Provider == "azure" && identifier(a.group))
	if gce || byIP || a.Provider == "fly" && identifier(a.app) {
		a.Scopes = append(a.Scopes, "vm")
		a.Note = "Review the provider ID before deleting. Check for other workloads outside this list."
	}
	if gce {
		a.Scopes = append(a.Scopes, "vm-ui")
	}
	if ownBucket && matches(`^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$`, a.bucket) &&
		(gce && a.bucket == a.project+"-"+a.Slug || aws && !a.externalS3 && strings.HasPrefix(a.bucket, a.Slug+"-state-")) {
		a.Scopes = append(a.Scopes, "storage")
	}
}

func discover() (*fleet, error) {
	home := strings.TrimSpace(os.Getenv("LIFTOFF_HOME_DIR"))
	if home == "" {
		dir, err := os.UserHomeDir()
		if err != nil {
			return nil, err
		}
		home = dir
	}
	home, err := filepath.Abs(home)
	if err != nil {
		return nil, err
	}
	path := cmp.Or(strings.TrimSpace(os.Getenv("LIFTOFF_REGISTRY_PATH")), filepath.Join(home, ".liftoff", "agents.json"))
	reg, err := readRegistry(path)
	if err != nil {
		return nil, err
	}
	dirs := []string{}
	for _, row := range reg["agents"].([]any) {
		dirs = append(dirs, row.(map[string]any)["repoDir"].(string))
	}
	root := filepath.Join(home, "CloudAgents")
	entries, err := os.ReadDir(root)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	exists := func(dir, name string) bool {
		_, err := os.Stat(filepath.Join(dir, name))
		return !errors.Is(err, os.ErrNotExist)
	}
	for _, entry := range entries {
		dir := filepath.Join(root, entry.Name())
		if entry.IsDir() && (exists(dir, "agent.config.env") || exists(dir, "agent.config.env.example")) {
			dirs = append(dirs, dir)
		}
	}
	cwd, err := os.Getwd()
	if err != nil {
		return nil, err
	}
	if exists(cwd, "agent.config.env") || exists(cwd, "agent.config.env.example") && exists(cwd, "src/cli.ts") {
		dirs = append(dirs, cwd)
	}
	hidden := map[string]bool{}
	for _, item := range reg["removed"].([]any) {
		dir := item.(string)
		id, err := identity(dir)
		if err != nil {
			return nil, err
		}
		hidden[id] = true
		dirs = append(dirs, dir)
	}
	seen := map[string]bool{}
	all := []*agent{}
	f := &fleet{path, reg, []*agent{}}
	for _, dir := range dirs {
		dir = filepath.Clean(dir)
		if _, err := os.Stat(dir); errors.Is(err, os.ErrNotExist) {
			continue
		} else if err != nil {
			return nil, err
		}
		id, err := identity(dir)
		if err != nil {
			return nil, err
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		a, err := describe(dir, id)
		if err != nil {
			return nil, err
		}
		all = append(all, a)
		if !hidden[id] {
			f.agents = append(f.agents, a)
		}
	}
	for _, a := range f.agents {
		a.classify(all)
	}
	return f, nil
}
