// Command aoupdate-verify reports metadata for a trusted archive. It does not
// extract, publish, install, or apply any artifact. Optional Linux quarantine
// retains only the verified archive in a private, single-slot directory.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"

	"auroraops/internal/pkg/offlineupdate"
)

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("aoupdate-verify", flag.ContinueOnError)
	fs.SetOutput(stderr)
	bundle := fs.String("bundle", "", "path to the offline bundle")
	trust := fs.String("trusted-key", "", "local pre-provisioned Ed25519 PKIX public-key PEM")
	deploy := fs.String("deployment", "", "linux-standalone or linux-container")
	arch := fs.String("arch", "", "current server architecture: amd64 or arm64")
	current := fs.String("current-version", "", "current server version, MAJOR.MINOR.PATCH")
	quarantine := fs.String("quarantine-dir", "", "optional absolute path to the private local quarantine directory (Linux)")
	sequence := fs.Uint64("last-release-sequence", 0, "last trusted release sequence; 0 for first use")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	explicit := false
	fs.Visit(func(f *flag.Flag) {
		if f.Name == "last-release-sequence" {
			explicit = true
		}
	})
	if fs.NArg() != 0 || *bundle == "" || *trust == "" || *deploy == "" || *arch == "" || *current == "" || !explicit {
		fmt.Fprintln(stderr, "all six flags are required; see -help")
		return 2
	}
	report, err := verifyInMode(*bundle, *trust, *quarantine, offlineupdate.Options{
		Deployment: *deploy, Architecture: *arch, CurrentVersion: *current, LastReleaseSequence: *sequence,
	})
	if err != nil {
		fmt.Fprintln(stderr, "verification failed:", err)
		return 1
	}
	enc := json.NewEncoder(stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(report); err != nil {
		fmt.Fprintln(stderr, "report write failed:", err)
		return 1
	}
	return 0
}

func verifyInMode(bundle, trust, quarantine string, options offlineupdate.Options) (any, error) {
	keyFile, _, err := openRegular(trust, 4096)
	if err != nil {
		return offlineupdate.Report{}, fmt.Errorf("open trusted public key: %w", err)
	}
	defer keyFile.Close()
	keyData, err := io.ReadAll(io.LimitReader(keyFile, 4097))
	if err != nil {
		return offlineupdate.Report{}, fmt.Errorf("read trusted public key: %w", err)
	}
	key, err := offlineupdate.PublicKey(keyData)
	if err != nil {
		return offlineupdate.Report{}, err
	}
	file, size, err := openRegular(bundle, offlineupdate.MaxArchiveBytes)
	if err != nil {
		return offlineupdate.Report{}, fmt.Errorf("open bundle: %w", err)
	}
	defer file.Close()
	if quarantine != "" {
		return offlineupdate.Quarantine(quarantine, file, key, options)
	}
	return offlineupdate.Verify(file, size, key, options)
}

func openRegular(path string, max int64) (*os.File, int64, error) {
	initial, err := os.Lstat(path)
	if err != nil {
		return nil, 0, err
	}
	if !initial.Mode().IsRegular() || initial.Size() <= 0 || initial.Size() > max {
		return nil, 0, errors.New("expected a nonempty regular file within the size limit")
	}
	file, err := openReadOnly(path)
	if err != nil {
		return nil, 0, err
	}
	current, err := file.Stat()
	if err != nil {
		file.Close()
		return nil, 0, err
	}
	if !current.Mode().IsRegular() || !os.SameFile(initial, current) || initial.Size() != current.Size() {
		file.Close()
		return nil, 0, errors.New("file changed while opening")
	}
	return file, current.Size(), nil
}
