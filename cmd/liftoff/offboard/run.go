package offboard

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"slices"
	"strconv"
)

const help = "liftoff offboard [--json | --dry-run]\nRun without flags in a terminal to choose an agent. Both flags only list agents."
const changed = "The agent or host changed. Review the list again."

func choose(input *bufio.Scanner, question string, labels []string) (int, error) {
	fmt.Println(question)
	for i, label := range labels {
		fmt.Printf("%d. %s\n", i+1, clean(label))
	}
	fmt.Print("Enter a number or press Enter to cancel: ")
	if input.Scan() {
		for i := range labels {
			if input.Text() == strconv.Itoa(i+1) {
				return i, nil
			}
		}
	}
	return 0, errors.New("Cancelled. Nothing was removed.")
}

func (a *agent) current(scope string) (*fleet, error) {
	f, err := discover()
	if err == nil {
		for _, b := range f.agents {
			if b.Dir == a.Dir && b.identity == a.identity && b.raw == a.raw && slices.Contains(b.Scopes, scope) {
				return f, nil
			}
		}
	}
	return nil, errors.New(changed)
}

func (a *agent) preview(scope string) ([]resource, error) {
	if _, err := a.current(scope); err != nil {
		return nil, err
	}
	if scope == "remove" {
		return nil, nil
	}
	targets := a.inspect(scope)
	if len(targets) == 0 || slices.ContainsFunc(targets, func(t resource) bool { return !matches(`^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{1,240}$`, t.id) }) {
		return nil, errors.New("Could not verify ownership. Check the provider CLI, account and resource ID. Buckets need a matching liftoff-agent tag. Nothing was deleted.")
	}
	_, err := a.current(scope)
	return targets, err
}

func (a *agent) confirm(input *bufio.Scanner, scope string) error {
	plan, err := a.preview(scope)
	if err != nil {
		return err
	}
	fmt.Println(clean(a.Dir))
	fmt.Println(a.Host)
	for _, target := range plan {
		fmt.Println(target.label, "·", target.id)
	}
	phrase := "DELETE " + a.Slug
	switch scope {
	case "remove":
		fmt.Println("Files, schedules and cloud charges remain. This only hides the agent from the list.")
		phrase = "REMOVE " + a.Slug
	case "storage":
		fmt.Println("This deletes all backups in the bucket. Stop writes first. The VM and local files stay.")
		phrase = "DELETE " + a.bucket
	default:
		fmt.Println("Server data and attached disks may be lost. Backups and local files stay. Other services may still cost money.")
	}
	fmt.Printf("Type %s to confirm or press Enter to cancel: ", clean(phrase))
	if clean(phrase) != phrase || !input.Scan() || input.Text() != phrase {
		return errors.New("Confirmation did not match. Nothing was removed.")
	}
	if scope == "remove" {
		f, err := a.current(scope)
		if err != nil {
			return err
		}
		if f.hide(a) != nil {
			return errors.New("Could not save the fleet registry. Check file permissions.")
		}
		fmt.Println("Removed from the list. Files and cloud services are unchanged.")
		return nil
	}
	fresh, err := a.preview(scope)
	if err != nil {
		return err
	}
	if !reflect.DeepEqual(plan, fresh) {
		return errors.New(changed)
	}
	for _, target := range fresh {
		data, err := invoke(target.command...)
		if err != nil || a.Provider == "aws" && scope == "vm" && !accepted(data) {
			return fmt.Errorf("Deletion unconfirmed for %s. Check the provider before retrying. The agent remains listed.", target.label)
		}
		fmt.Println("Deletion requested for " + target.label + ".")
	}
	fmt.Println("Verify completion and remaining charges with the provider before removing the agent from this list.")
	return nil
}

func Run(args []string) error {
	if len(args) == 1 && (args[0] == "-h" || args[0] == "--help") {
		fmt.Println(help)
		return nil
	}
	for _, arg := range args {
		if arg != "--json" && arg != "--dry-run" {
			return errors.New(help)
		}
	}
	f, err := discover()
	if err != nil {
		return errors.New("Cannot read the fleet registry or agent configuration. Check agents.json and file permissions before making changes.")
	}
	if len(args) > 0 || !terminal(os.Stdin) || !terminal(os.Stdout) {
		encoder := json.NewEncoder(os.Stdout)
		encoder.SetIndent("", "  ")
		return encoder.Encode(f.agents)
	}
	if len(f.agents) == 0 {
		fmt.Println("No agents listed on this computer.")
		return nil
	}
	options := []string{}
	for _, a := range f.agents {
		label := a.Name + " · " + a.Provider
		if a.Host != a.Provider {
			label += " · " + a.Host
		}
		options = append(options, label+" · "+a.Dir)
	}
	input := bufio.NewScanner(os.Stdin)
	i, err := choose(input, "Which agent?", options)
	if err != nil {
		return err
	}
	selected := f.agents[i]
	fmt.Println(selected.Note)
	labels := map[string]string{
		"remove":  "Remove from this list only",
		"vm":      "Delete the server only",
		"vm-ui":   "Delete the server and its dedicated dashboard",
		"storage": "Delete the dedicated backup bucket and its contents",
	}
	options = nil
	for _, scope := range selected.Scopes {
		options = append(options, labels[scope])
	}
	i, err = choose(input, "What should LiftOff remove?", options)
	if err != nil {
		return err
	}
	return selected.confirm(input, selected.Scopes[i])
}
