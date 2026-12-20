package service

import (
	"errors"
	"net"
	"net/url"
	"strings"

	"auroraops-client/internal/enrollclient"
)

// MachineHTTPSOrigin normalizes the one administrator-approved HTTPS origin.
func MachineHTTPSOrigin(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Opaque != "" || !strings.EqualFold(u.Scheme, "https") || u.Hostname() == "" ||
		u.User != nil || (u.Path != "" && u.Path != "/") || u.RawPath != "" || u.RawQuery != "" ||
		u.ForceQuery || u.Fragment != "" || u.RawFragment != "" || strings.HasSuffix(u.Host, ":") ||
		strings.Contains(u.Host, "%") {
		return "", errors.New("machine service requires an HTTPS origin without a path, credentials, query, or fragment")
	}
	host := strings.ToLower(u.Hostname())
	if port := u.Port(); port != "" && port != "443" {
		host = net.JoinHostPort(host, port)
	} else if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	return "https://" + host, nil
}

func (d *Daemon) newEndpointClient(serverURL, caPath string) (*enrollclient.Client, error) {
	if d.cfg.ApprovedMachineOrigin == "" {
		if d.cfg.linuxSystemMode {
			return nil, errors.New("the system daemon has no approved server origin")
		}
		return enrollclient.New(serverURL, d.resolveCA(caPath))
	}
	if strings.TrimSpace(caPath) != "" {
		return nil, errors.New("machine service cannot open a desktop-supplied certificate file")
	}
	origin, err := MachineHTTPSOrigin(serverURL)
	if err != nil || origin != d.cfg.ApprovedMachineOrigin {
		return nil, errors.New("server is not the machine administrator's approved HTTPS origin")
	}
	return enrollclient.NewMachineServiceClient(origin)
}
