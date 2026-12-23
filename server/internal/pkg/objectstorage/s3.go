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
	case "", "database", "local":
		return nil, nil
	case "s3":
	default:
		return nil, errors.New("storage driver must be database, local, or s3")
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

// ObjectEntry describes a file or virtual directory stored in S3/MinIO/RustFS.
type ObjectEntry struct {
	Key     string
	Size    int64
	ModTime time.Time
	IsDir   bool
}

func (s *Store) Bucket() string { return s.bucket }
func (s *Store) Prefix() string { return s.prefix }

func (s *Store) fullKey(relKey string) string {
	k := strings.TrimLeft(relKey, "/")
	if s.prefix == "" {
		return k
	}
	return s.prefix + "/" + k
}

// ListObjects lists direct children (files and CommonPrefixes directories) under relPrefix.
func (s *Store) ListObjects(ctx context.Context, relPrefix string) ([]ObjectEntry, error) {
	prefix := s.fullKey(relPrefix)
	if prefix != "" && !strings.HasSuffix(prefix, "/") {
		prefix += "/"
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

	var entries []ObjectEntry
	var token *string
	for {
		out, err := s.client.ListObjectsV2(ctx, &s3.ListObjectsV2Input{
			Bucket:            aws.String(s.bucket),
			Prefix:            aws.String(prefix),
			Delimiter:         aws.String("/"),
			ContinuationToken: token,
		})
		if err != nil {
			return nil, fmt.Errorf("S3 ListObjectsV2: %w", err)
		}
		for _, cp := range out.CommonPrefixes {
			k := aws.ToString(cp.Prefix)
			entries = append(entries, ObjectEntry{
				Key:   strings.TrimPrefix(k, s.fullKey("")),
				IsDir: true,
			})
		}
		for _, obj := range out.Contents {
			k := aws.ToString(obj.Key)
			if k == prefix || strings.HasSuffix(k, "/.aurora_keep") {
				continue
			}
			var mt time.Time
			if obj.LastModified != nil {
				mt = *obj.LastModified
			}
			entries = append(entries, ObjectEntry{
				Key:     strings.TrimPrefix(k, s.fullKey("")),
				Size:    aws.ToInt64(obj.Size),
				ModTime: mt,
			})
		}
		if !aws.ToBool(out.IsTruncated) || out.NextContinuationToken == nil {
			break
		}
		token = out.NextContinuationToken
	}
	return entries, nil
}

// PutObjectStream uploads an arbitrary object stream (e.g. installer or shared file).
func (s *Store) PutObjectStream(ctx context.Context, relKey string, r io.Reader, size int64, contentType string) error {
	if strings.TrimSpace(contentType) == "" {
		contentType = "application/octet-stream"
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	in := &s3.PutObjectInput{
		Bucket:      aws.String(s.bucket),
		Key:         aws.String(s.fullKey(relKey)),
		Body:        r,
		ContentType: aws.String(contentType),
	}
	if size >= 0 {
		in.ContentLength = aws.Int64(size)
	}
	if _, err := s.client.PutObject(ctx, in); err != nil {
		return fmt.Errorf("S3 PutObject: %w", err)
	}
	return nil
}

// OpenObjectStream opens an object stream for reading. Caller must close the returned ReadCloser.
func (s *Store) OpenObjectStream(ctx context.Context, relKey string) (io.ReadCloser, int64, error) {
	out, err := s.client.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(s.bucket),
		Key:    aws.String(s.fullKey(relKey)),
	})
	if err != nil {
		return nil, 0, fmt.Errorf("S3 GetObject: %w", err)
	}
	return out.Body, aws.ToInt64(out.ContentLength), nil
}

// DeleteObject removes a single object key.
func (s *Store) DeleteObject(ctx context.Context, relKey string) error {
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	if _, err := s.client.DeleteObject(ctx, &s3.DeleteObjectInput{
		Bucket: aws.String(s.bucket),
		Key:    aws.String(s.fullKey(relKey)),
	}); err != nil {
		return fmt.Errorf("S3 DeleteObject: %w", err)
	}
	return nil
}

// CopyObject copies an object within the same bucket.
func (s *Store) CopyObject(ctx context.Context, srcRelKey, dstRelKey string) error {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	copySrc := url.PathEscape(s.bucket + "/" + s.fullKey(srcRelKey))
	if _, err := s.client.CopyObject(ctx, &s3.CopyObjectInput{
		Bucket:     aws.String(s.bucket),
		CopySource: aws.String(copySrc),
		Key:        aws.String(s.fullKey(dstRelKey)),
	}); err != nil {
		return fmt.Errorf("S3 CopyObject: %w", err)
	}
	return nil
}
