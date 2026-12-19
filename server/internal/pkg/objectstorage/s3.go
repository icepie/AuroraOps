// Package objectstorage implements a private, path-style S3 image store.
package objectstorage

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"auroraops/internal/config"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

type Store struct {
	client *s3.Client
	bucket string
	prefix string
}

const (
	requestTimeout = 10 * time.Second
	maxCredential  = 4096
	maxImage       = 2 << 20
)

var (
	bucketPattern   = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$`)
	labelPattern    = regexp.MustCompile(`^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$`)
	regionPattern   = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)
	prefixPattern   = regexp.MustCompile(`^[a-zA-Z0-9_-]+(?:/[a-zA-Z0-9_-]+)*$`)
	imageKeyPattern = regexp.MustCompile(`^branding/(logo|icon)/[a-f0-9]{64}\.png$`)
)

// New returns no remote store for the default database mode. It validates only
// static configuration; the deployment provisions the bucket separately.
func New(cfg config.StorageConfig) (*Store, error) {
	switch cfg.Driver {
	case "", "database":
		return nil, nil
	case "s3":
	default:
		return nil, errors.New("storage driver must be database or s3")
	}
	endpoint, err := validateEndpoint(cfg.Endpoint)
	if err != nil {
		return nil, err
	}
	if !bucketPattern.MatchString(cfg.Bucket) || strings.Contains(cfg.Bucket, "..") ||
		strings.Contains(cfg.Bucket, ".-") || strings.Contains(cfg.Bucket, "-.") || net.ParseIP(cfg.Bucket) != nil {
		return nil, errors.New("storage bucket name is invalid")
	}
	if !regionPattern.MatchString(cfg.Region) {
		return nil, errors.New("storage region is invalid")
	}
	if len(cfg.KeyPrefix) > 128 || !prefixPattern.MatchString(cfg.KeyPrefix) {
		return nil, errors.New("storage key prefix is invalid")
	}
	access, err := readCredential("AURORA_STORAGE_ACCESS_KEY")
	if err != nil {
		return nil, err
	}
	secret, err := readCredential("AURORA_STORAGE_SECRET_KEY")
	if err != nil {
		return nil, err
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	httpClient := &http.Client{
		Transport: transport,
		Timeout:   requestTimeout,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse // Never forward signed requests.
		},
	}
	client := s3.New(s3.Options{
		BaseEndpoint: aws.String(endpoint), UsePathStyle: true,
		Region: cfg.Region, HTTPClient: httpClient,
		Credentials:                credentials.NewStaticCredentialsProvider(access, secret, ""),
		RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired,
		ResponseChecksumValidation: aws.ResponseChecksumValidationWhenRequired,
		RetryMaxAttempts:           2,
	})
	return &Store{client: client, bucket: cfg.Bucket, prefix: cfg.KeyPrefix}, nil
}

func validateEndpoint(raw string) (string, error) {
	u, err := url.Parse(raw)
	invalid := errors.New("storage endpoint must be an http or https server URL without credentials, path, query or fragment")
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") ||
		u.Opaque != "" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" ||
		u.ForceQuery || u.Fragment != "" || strings.Contains(raw, "#") ||
		u.RawPath != "" || (u.Path != "" && u.Path != "/") || strings.HasSuffix(u.Host, ":") {
		return "", invalid
	}
	host := u.Hostname()
	if net.ParseIP(host) == nil {
		if len(host) > 253 || strings.Contains(u.Host, "[") {
			return "", invalid
		}
		for _, part := range strings.Split(host, ".") {
			if !labelPattern.MatchString(part) {
				return "", invalid
			}
		}
	}
	if port := u.Port(); port != "" {
		n, err := strconv.Atoi(port)
		if err != nil || n < 1 || n > 65535 {
			return "", invalid
		}
	}
	return u.Scheme + "://" + u.Host, nil
}

func readCredential(name string) (string, error) {
	direct, file := os.Getenv(name), os.Getenv(name+"_FILE")
	if direct != "" && file != "" {
		return "", fmt.Errorf("set only one of %s or %s_FILE", name, name)
	}
	if file != "" {
		// Reject directories/FIFOs so startup cannot hang reading a secret.
		info, err := os.Stat(file)
		if err != nil || !info.Mode().IsRegular() || info.Size() > maxCredential {
			return "", fmt.Errorf("cannot read %s_FILE", name)
		}
		f, err := os.Open(file)
		if err != nil {
			return "", fmt.Errorf("cannot read %s_FILE", name)
		}
		defer f.Close()
		raw, err := io.ReadAll(io.LimitReader(f, maxCredential+1))
		if err != nil || len(raw) > maxCredential {
			return "", fmt.Errorf("cannot read %s_FILE", name)
		}
		direct = strings.TrimRight(string(raw), "\r\n")
	}
	if direct == "" || len(direct) > maxCredential ||
		strings.ContainsFunc(direct, func(r rune) bool { return r < '!' || r > '~' }) {
		return "", fmt.Errorf("set a valid credential using %s or %s_FILE", name, name)
	}
	return direct, nil
}

func (s *Store) Put(ctx context.Context, key string, data []byte) error {
	if !imageKeyPattern.MatchString(key) || len(data) == 0 || len(data) > maxImage {
		return errors.New("invalid image object")
	}
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	_, err := s.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(s.prefix + "/" + key),
		Body: bytes.NewReader(data), ContentType: aws.String("image/png"),
		ContentLength: aws.Int64(int64(len(data))),
	})
	if err != nil {
		return fmt.Errorf("S3 PutObject: %w", err)
	}
	return nil
}

func (s *Store) Get(ctx context.Context, key string) ([]byte, error) {
	if !imageKeyPattern.MatchString(key) {
		return nil, errors.New("invalid image object key")
	}
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	out, err := s.client.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(s.prefix + "/" + key),
	})
	if err != nil {
		return nil, fmt.Errorf("S3 GetObject: %w", err)
	}
	defer out.Body.Close()
	if out.ContentLength != nil && (*out.ContentLength <= 0 || *out.ContentLength > maxImage) {
		return nil, errors.New("invalid image object size")
	}
	data, err := io.ReadAll(io.LimitReader(out.Body, maxImage+1))
	if err != nil {
		return nil, fmt.Errorf("read S3 image: %w", err)
	}
	if len(data) == 0 || len(data) > maxImage {
		return nil, errors.New("invalid image object size")
	}
	return data, nil
}
