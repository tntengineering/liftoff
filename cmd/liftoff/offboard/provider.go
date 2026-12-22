package offboard

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strings"
	"time"
)

type resource struct {
	label, id string
	command   []string
}

type output struct{ data bytes.Buffer }

func (out *output) Write(data []byte) (int, error) {
	if out.data.Len()+len(data) > 2_000_000 {
		return 0, errors.New("Response too large.")
	}
	return out.data.Write(data)
}

func invoke(args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, args[0], args[1:]...)
	cmd.Env = append(os.Environ(), "AWS_PAGER=", "CLOUDSDK_CORE_DISABLE_PROMPTS=1")
	cmd.WaitDelay = 2 * time.Second
	out := &output{}
	cmd.Stdout = out
	if err := cmd.Run(); err != nil {
		return "", err
	}
	return strings.TrimSpace(out.data.String()), nil
}

func lookup(args ...string) any {
	data, err := invoke(args...)
	value := new(any)
	if err != nil || decode([]byte(data), value) != nil {
		return nil
	}
	return *value
}

func field(value any, keys ...string) any {
	for _, key := range keys {
		object, _ := value.(map[string]any)
		value = object[key]
	}
	return value
}

func text(value any, keys ...string) string {
	s, _ := field(value, keys...).(string)
	return s
}

func list(value any) []any {
	items, _ := value.([]any)
	return items
}

func numericID(value any) string {
	number, ok := value.(json.Number)
	if !ok {
		return ""
	}
	n, err := number.Int64()
	if err != nil || n <= 0 || n >= 1<<53 {
		return ""
	}
	return number.String()
}

func (a *agent) backups() []resource {
	if a.Provider == "gcp" {
		url, project := "gs://"+a.bucket, "--project="+a.project
		info := lookup("gcloud", "storage", "buckets", "describe", url, project, "--format=json")
		owner, err := invoke("gcloud", "projects", "describe", a.project, "--format=value(projectNumber)")
		number := field(info, "projectNumber")
		if number == nil {
			number = field(info, "project_number")
		}
		if err != nil || !matches(`^\d+$`, owner) || (number != owner && number != json.Number(owner)) || text(info, "labels", "liftoff-agent") != a.Slug {
			return nil
		}
		return []resource{{"All backups in " + url, owner + "/" + a.bucket, []string{"gcloud", "storage", "rm", "--recursive", url, project, "--quiet"}}}
	}
	if a.Provider != "aws" {
		return nil
	}
	owner, err := invoke("aws", "sts", "get-caller-identity", "--query", "Account", "--output", "text")
	if err != nil || !matches(`^\d{12}$`, owner) || a.bucket != a.Slug+"-state-"+owner {
		return nil
	}
	info := lookup("aws", "s3api", "get-bucket-tagging", "--bucket", a.bucket, "--expected-bucket-owner", owner, "--output", "json")
	for _, tag := range list(field(info, "TagSet")) {
		if text(tag, "Key") == "liftoff-agent" && text(tag, "Value") == a.Slug {
			return []resource{{"All backups in s3://" + a.bucket, owner + "/" + a.bucket, []string{"aws", "s3", "rb", "s3://" + a.bucket, "--force", "--region", a.aws}}}
		}
	}
	return nil
}

func (a *agent) inspect(scope string) []resource {
	if scope == "storage" {
		return a.backups()
	}
	vm := a.vm
	switch a.Provider {
	case "gcp":
		zone, project := "--zone="+a.zone, "--project="+a.project
		result, err := invoke("gcloud", "compute", "instances", "describe", vm, zone, project, "--format=value(id,serviceAccounts[0].email)")
		fields := strings.Fields(result)
		account := "@" + a.project + ".iam.gserviceaccount.com"
		if err != nil || len(fields) != 2 || !matches(`^\d+$`, fields[0]) || fields[1] != vm+account {
			return nil
		}
		targets := []resource{}
		if scope == "vm-ui" {
			ui, region := a.Slug+"-ui", "--region="+a.region
			output, err := invoke("gcloud", "run", "services", "describe", ui, project, region, "--format=value(metadata.uid,spec.template.spec.serviceAccountName)")
			service := strings.Fields(output)
			if err != nil || len(service) != 2 || service[1] != ui+account {
				return nil
			}
			targets = append(targets, resource{"Cloud Run " + ui, service[0], []string{"gcloud", "run", "services", "delete", ui, project, region, "--quiet"}})
		}
		return append(targets, resource{"Compute Engine " + vm, fields[0], []string{"gcloud", "compute", "instances", "delete", vm, zone, project, "--quiet"}})
	case "aws":
		info := lookup("aws", "lightsail", "get-instance", "--region", a.aws, "--instance-name", vm, "--output", "json")
		host := field(info, "instance")
		if text(host, "publicIpAddress") != a.ip || text(host, "name") != vm {
			return nil
		}
		return []resource{{"Lightsail " + vm, text(host, "arn"), []string{"aws", "lightsail", "delete-instance", "--region", a.aws, "--instance-name", vm, "--output", "json"}}}
	case "azure":
		info := lookup("az", "vm", "show", "--show-details", "--name", vm, "--resource-group", a.group, "--output", "json")
		path := text(info, "id")
		suffix := "/resourceGroups/" + a.group + "/providers/Microsoft.Compute/virtualMachines/" + vm
		if text(info, "publicIps") != a.ip || !matches(`(?i)^/subscriptions/[\w-]+`+regexp.QuoteMeta(suffix)+"$", path) {
			return nil
		}
		return []resource{{path, text(info, "vmId"), []string{"az", "vm", "delete", "--ids", path, "--yes"}}}
	case "fly":
		machines := list(lookup("flyctl", "machine", "list", "--app", a.app, "--json"))
		if len(machines) != 1 {
			return nil
		}
		id := text(machines[0], "id")
		if !matches(`^[a-f0-9]+$`, id) {
			return nil
		}
		return []resource{{"Fly Machine " + a.app, id, []string{"flyctl", "machine", "destroy", id, "--app", a.app, "--force"}}}
	case "digitalocean":
		data, err := invoke("doctl", "compute", "droplet", "list", "--format", "ID,Name,PublicIPv4", "--no-header")
		if err != nil {
			return nil
		}
		id := ""
		for _, line := range strings.Split(data, "\n") {
			row := strings.Fields(line)
			if len(row) >= 3 && row[1] == vm && row[2] == a.ip {
				if id != "" || !matches(`^\d+$`, row[0]) {
					return nil
				}
				id = row[0]
			}
		}
		return []resource{{"DigitalOcean " + vm, id, []string{"doctl", "compute", "droplet", "delete", id, "--force"}}}
	case "hetzner":
		host := lookup("hcloud", "server", "describe", vm, "--output", "json")
		if text(host, "name") != vm || text(host, "public_net", "ipv4", "ip") != a.ip {
			return nil
		}
		id := numericID(field(host, "id"))
		return []resource{{"Hetzner " + vm, id, []string{"hcloud", "server", "delete", id}}}
	case "linode":
		hosts := list(lookup("linode-cli", "linodes", "list", "--label", vm, "--json"))
		if len(hosts) != 1 || text(hosts[0], "label") != vm || !slices.Contains(list(field(hosts[0], "ipv4")), any(a.ip)) {
			return nil
		}
		id := numericID(field(hosts[0], "id"))
		return []resource{{"Linode " + vm, id, []string{"linode-cli", "linodes", "delete", id}}}
	}
	return nil
}

func accepted(data string) bool {
	response := map[string]any{}
	if decode([]byte(data), &response) != nil {
		return false
	}
	ops := list(response["operations"])
	for _, op := range ops {
		if status := text(op, "status"); status == "" || status == "Failed" {
			return false
		}
	}
	return len(ops) > 0
}
