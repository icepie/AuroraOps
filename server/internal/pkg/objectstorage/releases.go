package objectstorage

import (
	"context"
	"errors"
	"io"
	"net/http"
	"regexp"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

var releaseKeyPattern = regexp.MustCompile(`^[a-f0-9]{32}$`)

func (s *Store) releaseKey(id string) (*string, error) {
	if !releaseKeyPattern.MatchString(id) {
		return nil, errors.New("invalid release object identifier")
	}
	return aws.String(s.prefix + "/releases/" + id), nil
}

func releaseHTTPTimeout(options *s3.Options) {
	if existing, ok := options.HTTPClient.(*http.Client); ok {
		client := *existing
		client.Timeout = 5 * time.Minute
		options.HTTPClient = &client
	}
}

// PutRelease accepts a seekable, already bounded and hashed local spool.
func (s *Store) PutRelease(ctx context.Context, id string, body io.ReadSeeker, size int64) error {
	if size <= 0 || size > 256<<20 {
		return errors.New("invalid release object length")
	}
	key, err := s.releaseKey(id)
	if err != nil {
		return err
	}
	_, err = s.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket: aws.String(s.bucket), Key: key,
		Body: body, ContentType: aws.String("application/octet-stream"),
		ContentLength: aws.Int64(size),
	}, releaseHTTPTimeout)
	return err
}

func (s *Store) SizeRelease(ctx context.Context, id string) (int64, error) {
	key, err := s.releaseKey(id)
	if err != nil {
		return 0, err
	}
	out, err := s.client.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(s.bucket), Key: key})
	if err != nil {
		return 0, err
	}
	return aws.ToInt64(out.ContentLength), nil
}

func (s *Store) GetRelease(ctx context.Context, id string) (io.ReadCloser, int64, error) {
	key, err := s.releaseKey(id)
	if err != nil {
		return nil, 0, err
	}
	out, err := s.client.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(s.bucket), Key: key}, releaseHTTPTimeout)
	if err != nil {
		return nil, 0, err
	}
	return out.Body, aws.ToInt64(out.ContentLength), nil
}

func (s *Store) DeleteRelease(ctx context.Context, id string) error {
	key, err := s.releaseKey(id)
	if err != nil {
		return err
	}
	_, err = s.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(s.bucket), Key: key})
	return err
}
