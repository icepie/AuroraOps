package system

import (
	"context"
	"errors"
	"net/mail"
	"strings"
	"unicode"
	"unicode/utf8"

	"auroraops/internal/pkg/password"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/logger"
)

type ProfileFields struct {
	RealName *string `json:"realName"`
	Email    *string `json:"email"`
	Mobile   *string `json:"mobile"`
}

type ProfileValues struct {
	RealName string `json:"realName"`
	Email    string `json:"email"`
	Mobile   string `json:"mobile"`
}

var (
	ErrProfileFields   = errors.New("请至少填写一项个人资料")
	ErrProfileName     = errors.New("显示名不得超过 64 个字符，且不能包含控制字符")
	ErrProfileEmail    = errors.New("请输入有效的电子邮箱，或留空")
	ErrProfileMobile   = errors.New("请输入有效的电话号码（6 至 18 位数字），或留空")
	ErrOldPassword     = errors.New("当前密码不正确")
	ErrSamePassword    = errors.New("新密码不能与当前密码相同")
	ErrWeakPassword    = errors.New("新密码须至少 12 个字符且最多 72 字节；12 至 15 个字符混合字母、数字和符号，16 个字符以上至少混合其中两类")
	ErrProfileInactive = errors.New("登录状态已失效，请重新登录")
)

func cleanProfileField(value *string, max int, validate func(string) bool) (string, bool) {
	v := strings.TrimSpace(*value)
	return v, utf8.RuneCountInString(v) <= max && strings.IndexFunc(v, unicode.IsControl) == -1 &&
		(v == "" || validate == nil || validate(v))
}

func isProfileEmail(email string) bool {
	addr, err := mail.ParseAddress(email)
	return err == nil && addr.Name == "" && addr.Address == email
}

func isProfilePhone(phone string) bool {
	digits := 0
	for i, char := range phone {
		switch {
		case char >= '0' && char <= '9':
			digits++
		case char == '+' && i == 0:
		case char == ' ' || char == '.' || char == '-' || char == '(' || char == ')':
		default:
			return false
		}
	}
	return digits >= 6 && digits <= 18
}

// UpdateMyProfile only operates on the server-provided current account ID.
func (s *Service) UpdateMyProfile(ctx context.Context, id int64, fields ProfileFields) (ProfileValues, error) {
	var values ProfileValues
	updates := make(map[string]any)
	if fields.RealName != nil {
		name, valid := cleanProfileField(fields.RealName, 64, nil)
		if !valid {
			return values, ErrProfileName
		}
		updates["real_name"] = name
	}
	if fields.Email != nil {
		email, valid := cleanProfileField(fields.Email, 128, isProfileEmail)
		if !valid {
			return values, ErrProfileEmail
		}
		updates["email"] = email
	}
	if fields.Mobile != nil {
		mobile, valid := cleanProfileField(fields.Mobile, 32, isProfilePhone)
		if !valid {
			return values, ErrProfileMobile
		}
		updates["mobile"] = mobile
	}
	if len(updates) == 0 {
		return values, ErrProfileFields
	}

	// Avoid leaking personal contact details through SQL/error logs.
	err := s.db.WithContext(ctx).Session(&gorm.Session{Logger: logger.Default.LogMode(logger.Silent)}).
		Transaction(func(tx *gorm.DB) error {
			var m AdminMember
			err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
				Select("id", "status").Where("id = ?", id).Take(&m).Error
			if errors.Is(err, gorm.ErrRecordNotFound) || (err == nil && m.Status != StatusEnabled) {
				return ErrProfileInactive
			}
			if err != nil {
				return err
			}
			if err = tx.Model(&m).Updates(updates).Error; err != nil {
				return err
			}
			return tx.Model(&AdminMember{}).Select("real_name", "email", "mobile").Where("id = ?", id).Take(&values).Error
		})
	return values, err
}

func strongNewPassword(plain string) bool {
	length := utf8.RuneCountInString(plain)
	if length < 12 || len(plain) > 72 || !utf8.ValidString(plain) {
		return false
	}
	var letters, numbers, symbols bool
	distinct := map[rune]bool{}
	for _, char := range plain {
		if unicode.IsControl(char) {
			return false
		}
		if unicode.IsLetter(char) {
			letters = true
		}
		if unicode.IsNumber(char) {
			numbers = true
		}
		if unicode.IsPunct(char) || unicode.IsSymbol(char) {
			symbols = true
		}
		if !unicode.IsSpace(char) {
			distinct[char] = true
		}
	}
	classes := 0
	for _, present := range []bool{letters, numbers, symbols} {
		if present {
			classes++
		}
	}
	return len(distinct) >= 6 && (classes == 3 || (length >= 16 && classes >= 2))
}

// ChangeMyPassword refuses to write unless session revocation can participate
// in the same database transaction. Update and revocation succeed or roll back together.
func (s *Service) ChangeMyPassword(ctx context.Context, id int64, oldPassword, newPassword string,
	revoke func(context.Context, *gorm.DB, int64) error) error {
	if revoke == nil {
		return errors.New("session revocation unavailable")
	}
	if oldPassword == "" || len(oldPassword) > 1024 {
		return ErrOldPassword
	}
	if oldPassword == newPassword {
		return ErrSamePassword
	}
	if !strongNewPassword(newPassword) {
		return ErrWeakPassword
	}
	db := s.db.WithContext(ctx).Session(&gorm.Session{Logger: logger.Default.LogMode(logger.Silent)})
	return db.Transaction(func(tx *gorm.DB) error {
		var current AdminMember
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Select("id", "status", "password_hash", "salt").Where("id = ?", id).Take(&current).Error
		if errors.Is(err, gorm.ErrRecordNotFound) || (err == nil && current.Status != StatusEnabled) {
			return ErrProfileInactive
		}
		if err != nil {
			return err
		}
		if password.Verify(oldPassword, current.Salt, current.PasswordHash) != nil {
			return ErrOldPassword
		}
		hash, err := password.Hash(newPassword)
		if err != nil {
			return err
		}
		result := tx.Model(&AdminMember{}).Where("id = ? AND status = ? AND password_hash = ? AND salt = ?",
			id, StatusEnabled, current.PasswordHash, current.Salt).Updates(map[string]any{"password_hash": hash, "salt": ""})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrProfileInactive
		}
		return revoke(ctx, tx, id)
	})
}

// VerifyMyPassword checks the current enabled user's login password (used for lockscreen unlock)
// without logging password material or mutating sessions.
func (s *Service) VerifyMyPassword(ctx context.Context, id int64, plain string) error {
	if plain == "" || len(plain) > 1024 {
		return ErrOldPassword
	}
	var current AdminMember
	err := s.db.WithContext(ctx).Session(&gorm.Session{Logger: logger.Default.LogMode(logger.Silent)}).
		Select("id", "status", "password_hash", "salt").Where("id = ?", id).Take(&current).Error
	if errors.Is(err, gorm.ErrRecordNotFound) || (err == nil && current.Status != StatusEnabled) {
		return ErrProfileInactive
	}
	if err != nil {
		return err
	}
	if password.Verify(plain, current.Salt, current.PasswordHash) != nil {
		return ErrOldPassword
	}
	return nil
}
