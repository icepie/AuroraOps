package password

import (
	"crypto/md5"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"strings"

	"golang.org/x/crypto/bcrypt"
)

var ErrInvalidPassword = errors.New("账号或密码不正确")

// Hash generates a bcrypt hash for newly created or updated passwords.
func Hash(plain string) (string, error) {
	b, err := bcrypt.GenerateFromPassword([]byte(plain), bcrypt.DefaultCost)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// Verify checks a plaintext password against either a bcrypt hash or a legacy
// HotGo MD5(password + salt) hash for seamless database migration.
func Verify(plain, salt, storedHash string) error {
	if storedHash == "" {
		return ErrInvalidPassword
	}
	if strings.HasPrefix(storedHash, "$2a$") || strings.HasPrefix(storedHash, "$2b$") || strings.HasPrefix(storedHash, "$2y$") {
		if err := bcrypt.CompareHashAndPassword([]byte(storedHash), []byte(plain)); err != nil {
			return ErrInvalidPassword
		}
		return nil
	}
	sum := md5.Sum([]byte(plain + salt))
	legacyHex := hex.EncodeToString(sum[:])
	if subtle.ConstantTimeCompare([]byte(legacyHex), []byte(strings.ToLower(storedHash))) != 1 {
		return ErrInvalidPassword
	}
	return nil
}
