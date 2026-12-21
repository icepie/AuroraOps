package jwt

import (
	"errors"
	"fmt"
	"time"

	jwtv5 "github.com/golang-jwt/jwt/v5"
)

var ErrInvalidToken = errors.New("登录状态已失效，请重新登录")

// Claims holds authenticated user identity injected into Gin context.
type Claims struct {
	UserID   int64  `json:"userId"`
	Username string `json:"username"`
	RealName string `json:"realName"`
	RoleID   int64  `json:"roleId"`
	RoleKey  string `json:"roleKey"`
	DeptID   int64  `json:"deptId"`
	App      string `json:"app"`
	jwtv5.RegisteredClaims
}

type Manager struct {
	secret []byte
	issuer string
	ttl    time.Duration
}

func NewManager(secret, issuer string, expireHours int) *Manager {
	if expireHours <= 0 {
		expireHours = 168
	}
	return &Manager{
		secret: []byte(secret),
		issuer: issuer,
		ttl:    time.Duration(expireHours) * time.Hour,
	}
}

func (m *Manager) Sign(claims Claims) (string, time.Time, error) {
	return m.SignWithTTL(claims, m.ttl)
}

func (m *Manager) SignWithTTL(claims Claims, ttl time.Duration) (string, time.Time, error) {
	if ttl <= 0 || ttl > m.ttl {
		ttl = m.ttl
	}
	now := time.Now()
	expiresAt := now.Add(ttl)
	claims.RegisteredClaims = jwtv5.RegisteredClaims{
		ID:        claims.ID,
		Issuer:    m.issuer,
		Subject:   fmt.Sprintf("%d", claims.UserID),
		IssuedAt:  jwtv5.NewNumericDate(now),
		ExpiresAt: jwtv5.NewNumericDate(expiresAt),
	}
	token := jwtv5.NewWithClaims(jwtv5.SigningMethodHS256, claims)
	signed, err := token.SignedString(m.secret)
	if err != nil {
		return "", time.Time{}, err
	}
	return signed, expiresAt, nil
}

func (m *Manager) Parse(tokenString string) (*Claims, error) {
	token, err := jwtv5.ParseWithClaims(tokenString, &Claims{}, func(t *jwtv5.Token) (interface{}, error) {
		if _, ok := t.Method.(*jwtv5.SigningMethodHMAC); !ok {
			return nil, ErrInvalidToken
		}
		return m.secret, nil
	})
	if err != nil || !token.Valid {
		return nil, ErrInvalidToken
	}
	claims, ok := token.Claims.(*Claims)
	if !ok {
		return nil, ErrInvalidToken
	}
	return claims, nil
}
