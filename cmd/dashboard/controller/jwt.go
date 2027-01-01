package controller

import (
	"crypto/sha256"
	"encoding/hex"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	jwt "github.com/appleboy/gin-jwt/v2"
	"github.com/gin-gonic/gin"
	"github.com/goccy/go-json"
	"golang.org/x/crypto/bcrypt"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/idcodec"
	"github.com/CyL-Cly/wushang-panel/pkg/utils"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

const (
	jwtClaimUserID = "uid"
	jwtClaimKeyID  = "keyId"
	jwtKeyIDBytes  = 32
)

func uaHash(c *gin.Context) string {
	sum := sha256.Sum256([]byte(c.Request.UserAgent()))
	return hex.EncodeToString(sum[:])
}

func issueJWTSession(c *gin.Context, user *model.User, jwtTimeoutHours int) (map[string]interface{}, error) {
	return issueSession(c, user, jwtTimeoutHours, "")
}

func issueSession(c *gin.Context, user *model.User, jwtTimeoutHours int, subject string) (map[string]interface{}, error) {
	keyID, err := utils.GenerateRandomString(jwtKeyIDBytes)
	if err != nil {
		return nil, err
	}
	// encodedUID is reversible Sqids obfuscation keyed by JWTSecretKey, NOT
	// a one-way hash. It exists to defeat enumeration on the wire, not to
	// keep the uid confidential — see L2 note in idcodec docs.
	encodedUID, err := idcodec.Encode(user.ID)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	sess := model.JWTSession{
		MyWebSubject: subject,
		KeyID:        keyID,
		UserID:       user.ID,
		IP:           c.GetString(model.CtxKeyRealIPStr),
		UAHash:       uaHash(c),
		TokenVersion: user.TokenVersion,
		ExpiresAt:    now.Add(time.Hour * time.Duration(jwtTimeoutHours)),
		CreatedAt:    now,
		LastUsedAt:   now,
	}
	if err := singleton.DB.Create(&sess).Error; err != nil {
		return nil, err
	}
	return map[string]interface{}{
		jwtClaimUserID: encodedUID,
		jwtClaimKeyID:  keyID,
	}, nil
}

func initParams() *jwt.GinJWTMiddleware {
	return &jwt.GinJWTMiddleware{
		Realm:      singleton.Conf.SiteName,
		Key:        []byte(singleton.Conf.JWTSecretKey),
		CookieName: "nz-jwt",
		SendCookie: false,
		// Pin the signing algorithm so a future library default change (or an
		// `alg: none` confusion attempt) cannot weaken token validation.
		SigningAlgorithm: "HS256",
		// Lax keeps OAuth callback redirects (top-level GET navigations from
		// the provider domain) working while blocking cross-site POST CSRF.
		CookieSameSite: http.SameSiteLaxMode,
		Timeout:        time.Hour * time.Duration(singleton.Conf.JWTTimeout),
		MaxRefresh:     time.Hour * time.Duration(singleton.Conf.JWTTimeout),
		IdentityKey:    model.CtxKeyAuthorizedUser,
		PayloadFunc:    payloadFunc(),

		IdentityHandler: identityHandler(),
		Authenticator:   authenticator(),
		Authorizator:    authorizator(),
		Unauthorized:    unauthorized(),
		TokenLookup:     "cookie: nz-jwt",
		TokenHeadName:   "Bearer",
		TimeFunc:        time.Now,

		LoginResponse: func(c *gin.Context, code int, token string, expire time.Time) {
			setSessionCookie(c, token, expire)
			c.JSON(http.StatusOK, model.CommonResponse[model.LoginResponse]{
				Success: true,
				Data: model.LoginResponse{

					Expire: expire.Format(time.RFC3339),
				},
			})
		},
		RefreshResponse: refreshResponse,
	}
}

const secureSessionCookie = "__Host-nz-jwt"

func sessionCookieName(c *gin.Context) string {
	if secured(c) {
		return secureSessionCookie
	}
	return "nz-jwt"
}

func setSessionCookie(c *gin.Context, token string, expire time.Time) {
	c.SetSameSite(http.SameSiteLaxMode)
	c.SetCookie(sessionCookieName(c), token, max(1, int(time.Until(expire).Seconds())), "/", "", secured(c), true)
	setCSRFCookie(c)
}
func payloadFunc() func(data any) jwt.MapClaims {
	return func(data any) jwt.MapClaims {
		if v, ok := data.(map[string]interface{}); ok {
			return v
		}
		return jwt.MapClaims{}
	}
}

func identityHandler() func(c *gin.Context) any {
	return func(c *gin.Context) any {
		claims := jwt.ExtractClaims(c)

		keyID, ok := claims[jwtClaimKeyID].(string)
		if !ok || keyID == "" {
			return nil
		}
		encodedUID, ok := claims[jwtClaimUserID].(string)
		if !ok || encodedUID == "" {
			return nil
		}
		claimUID, decodeErr := idcodec.Decode(encodedUID)
		var sess model.JWTSession
		if err := singleton.DB.First(&sess, "key_id = ?", keyID).Error; err != nil {
			return nil
		}
		if sess.RevokedAt != nil || (sess.MyWebSubject != "" && sess.MyWebSubject != os.Getenv("WUSHANG_MYWEB_SUBJECT")) {
			c.Set("revokedSession", true)
			c.SetCookie(sessionCookieName(c), "", -1, "/", "", secured(c), true)
			return nil
		}
		now := time.Now()
		if now.After(sess.ExpiresAt) {
			return nil
		}
		if decodeErr != nil || claimUID != sess.UserID {
			log.Printf("Revoking JWT session with invalid user claim for user %d", sess.UserID)
			_ = singleton.DB.Model(&model.JWTSession{}).Where("key_id = ?", keyID).Update("revoked_at", now).Error
			return nil
		}
		currentIP := c.GetString(model.CtxKeyRealIPStr)
		if !singleton.Conf.JWTIPChangeAllowed() && sess.IP != currentIP {
			c.Set(model.CtxKeyIsIPMismatch, true)
			return nil
		}

		var user model.User
		if err := singleton.DB.First(&user, sess.UserID).Error; err != nil {
			return nil
		}
		if user.TokenVersion != sess.TokenVersion {
			return nil
		}

		_ = singleton.DB.Model(&model.JWTSession{}).
			Where("key_id = ?", keyID).
			Update("last_used_at", now).Error

		c.Set(jwtClaimKeyID, keyID)
		return &user
	}
}

var dummyPasswordHash = sync.OnceValue(func() []byte {
	hash, err := bcrypt.GenerateFromPassword([]byte(token()), bcrypt.DefaultCost)
	if err != nil {
		panic(err)
	}
	return hash
})

// User Login
// @Summary user login
// @Schemes
// @Description user login
// @Accept json
// @param loginRequest body model.LoginRequest true "Login Request"
// @Produce json
// @Success 200 {object} model.CommonResponse[model.LoginResponse]
// @Router /login [post]
func authenticator() func(c *gin.Context) (any, error) {
	return func(c *gin.Context) (any, error) {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8192)
		var loginVals model.LoginRequest
		if err := c.ShouldBind(&loginVals); err != nil {
			return "", jwt.ErrMissingLoginValues
		}

		now := time.Now()
		account := digest(strings.ToLower(strings.TrimSpace(loginVals.Username)))
		if !loginBudget.take("", now) || !accountAttempts.take(account, now) {
			return nil, jwt.ErrFailedAuthentication
		}
		var user model.User
		realip := c.GetString(model.CtxKeyRealIPStr)
		err := singleton.DB.Select("id", "password", "reject_password", "token_version").Where("username = ?", loginVals.Username).Limit(1).Find(&user).Error
		if err != nil {
			return nil, jwt.ErrFailedAuthentication
		}
		hash := dummyPasswordHash()
		_, hashErr := bcrypt.Cost([]byte(user.Password))
		eligible := user.ID != 0 && !user.RejectPassword && hashErr == nil
		if eligible {
			hash = []byte(user.Password)
		}
		if bcrypt.CompareHashAndPassword(hash, []byte(loginVals.Password)) != nil || !eligible {
			_ = model.BlockIP(singleton.DB, realip, model.WAFBlockReasonTypeLoginFail, model.BlockIDUnknownUser)
			return nil, jwt.ErrFailedAuthentication
		}
		accountAttempts.reset(account)
		_ = model.UnblockIP(singleton.DB, realip, model.BlockIDUnknownUser)
		return issueJWTSession(c, &user, singleton.Conf.JWTTimeout)
	}
}

func authorizator() func(data any, c *gin.Context) bool {
	return func(data any, c *gin.Context) bool {
		u, ok := data.(*model.User)
		return ok && u != nil && u.Role.IsAdmin()
	}
}

// Both the admin and session-only middleware protect OpenWrt routes.
func abortV2Unauthorized(c *gin.Context) {
	if strings.HasPrefix(c.FullPath(), "/api/v2/servers/:id/openwrt/") {
		openWrtError(c, http.StatusUnauthorized, "unauthorized", "Sign in to access OpenWrt data.")
		return
	}
	c.AbortWithStatus(http.StatusUnauthorized)
}

func unauthorized() func(c *gin.Context, code int, message string) {
	return func(c *gin.Context, code int, message string) {
		if strings.HasPrefix(c.Request.URL.Path, "/api/v2/") {
			abortV2Unauthorized(c)
			return
		}
		c.JSON(http.StatusOK, model.CommonResponse[any]{
			Success: false,
			Error:   "ApiErrorUnauthorized",
		})
	}
}

// Refresh token
// @Summary Refresh token
// @Security BearerAuth
// @Schemes
// @Description Refresh token
// @Tags auth required
// @Produce json
// @Success 200 {object} model.CommonResponse[model.LoginResponse]
// @Router /refresh-token [post]
func refreshResponse(c *gin.Context, code int, token string, expire time.Time) {
	keyID := c.GetString(jwtClaimKeyID)
	if keyID == "" {
		// Without a session key the database validity cannot be extended, so the
		// new cookie would advertise a session the backend does not back.
		log.Printf("NEZHA>> Refusing token refresh without a session key")
		refreshFailed(c)
		return
	}

	result := singleton.DB.Model(&model.JWTSession{}).
		Where("key_id = ? AND revoked_at IS NULL", keyID).
		Updates(map[string]interface{}{
			"expires_at":   expire,
			"last_used_at": time.Now(),
		})
	if result.Error != nil || result.RowsAffected == 0 {
		// A failed write (locked database, revoked or deleted session) must not be
		// reported as a successful renewal: the client would keep an unusable
		// session until it expires instead of retrying or re-authenticating.
		log.Printf("NEZHA>> Failed to extend JWT session validity: %v (rows affected: %d)", result.Error, result.RowsAffected)
		refreshFailed(c)
		return
	}

	setSessionCookie(c, token, expire)
	c.JSON(http.StatusOK, model.CommonResponse[model.LoginResponse]{
		Success: true,
		Data: model.LoginResponse{

			Expire: expire.Format(time.RFC3339),
		},
	})
}

// refreshFailed answers a refresh that could not extend the stored session. The
// stale cookie is cleared so the client stops presenting a session the backend
// no longer honours.
func refreshFailed(c *gin.Context) {
	c.SetCookie(sessionCookieName(c), "", -1, "/", "", secured(c), true)
	c.JSON(http.StatusInternalServerError, model.CommonResponse[model.LoginResponse]{
		Success: false,
		Error:   "ApiErrorUnauthorized",
	})
}

func fallbackAuthMiddleware(mw *jwt.GinJWTMiddleware) func(c *gin.Context) {
	return func(c *gin.Context) {
		claims, err := mw.GetClaimsFromJWT(c)
		if err != nil {
			return
		}

		switch v := claims["exp"].(type) {
		case nil:
			return
		case float64:
			if int64(v) < mw.TimeFunc().Unix() {
				return
			}
		case json.Number:
			n, err := v.Int64()
			if err != nil {
				return
			}
			if n < mw.TimeFunc().Unix() {
				return
			}
		default:
			return
		}

		c.Set("JWT_PAYLOAD", claims)
		if identity := mw.IdentityHandler(c); identity != nil {
			c.Set(mw.IdentityKey, identity)
		}
		c.Next()
	}
}

// sessionOnlyMiddleware authenticates the caller and loads its session identity
// without applying the admin authorizator, and rejects the request when no valid
// session backs the token.
//
// It exists for endpoints that only act on the caller's own session: a member
// that was issued a JWT must be able to revoke that session. Every other
// authenticated route keeps requiring an admin through the regular middleware.
func sessionOnlyMiddleware(mw *jwt.GinJWTMiddleware) func(c *gin.Context) {
	return func(c *gin.Context) {
		claims, err := mw.GetClaimsFromJWT(c)
		if err != nil {
			abortV2Unauthorized(c)
			return
		}

		switch v := claims["exp"].(type) {
		case nil:
			abortV2Unauthorized(c)
			return
		case float64:
			if int64(v) < mw.TimeFunc().Unix() {
				abortV2Unauthorized(c)
				return
			}
		case json.Number:
			n, convErr := v.Int64()
			if convErr != nil || n < mw.TimeFunc().Unix() {
				abortV2Unauthorized(c)
				return
			}
		default:
			abortV2Unauthorized(c)
			return
		}

		c.Set("JWT_PAYLOAD", claims)
		identity := mw.IdentityHandler(c)
		if identity == nil {
			abortV2Unauthorized(c)
			return
		}
		c.Set(mw.IdentityKey, identity)
		c.Next()
	}
}
