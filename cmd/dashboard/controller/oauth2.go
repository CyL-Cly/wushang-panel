package controller

import (
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	jwt "github.com/appleboy/gin-jwt/v2"
	"github.com/gin-gonic/gin"
	"github.com/tidwall/gjson"
	"golang.org/x/oauth2"
	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/cmd/dashboard/controller/waf"
	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/utils"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

// OAuth2 carries authentication credentials. An explicitly configured HTTPS
// origin, including its port, is mandatory: never derive a callback scheme from
// Referer or an untrusted forwarding header, or accept an arbitrary Host.
func getRedirectURL(c *gin.Context) string {
	if c.Request.TLS == nil {
		peer, _ := netip.ParseAddr(c.RemoteIP())
		forwarded := c.Request.Header.Values("X-Forwarded-Proto")
		if !waf.TrustedProxy(peer) || len(forwarded) != 1 || forwarded[0] != "https" {
			return ""
		}
	}
	if singleton.Conf == nil {
		return ""
	}
	host := c.Request.Host
	origin, err := url.Parse("https://" + host)
	if err != nil || origin.Hostname() == "" || origin.Host != host || origin.User != nil ||
		origin.Path != "" || origin.RawQuery != "" || origin.ForceQuery || origin.Fragment != "" {
		return ""
	}
	allowed := append([]string{singleton.Conf.DashboardHost}, strings.Split(singleton.Conf.ReservedHosts, ",")...)
	for _, configured := range allowed {
		if strings.EqualFold(host, strings.TrimSpace(configured)) {
			return "https://" + strings.ToLower(host) + "/api/v1/oauth2/callback"
		}
	}
	return ""
}

// @Summary Get Oauth2 Redirect URL
// @Description Get Oauth2 Redirect URL
// @Produce json
// @Param provider path string true "provider"
// @Param type query int false "type" Enums(1) default(1)
// @Success 200 {object} model.Oauth2LoginResponse
// @Router /api/v1/oauth2/{provider} [get]
func oauth2redirect(c *gin.Context) (*model.Oauth2LoginResponse, error) {
	provider := c.Param("provider")
	if provider == "" {
		return nil, singleton.Localizer.ErrorT("provider is required")
	}

	rTypeInt, err := strconv.ParseUint(c.Query("type"), 10, 8)
	if err != nil {
		return nil, err
	}

	if model.Oauth2LoginType(rTypeInt) != model.RTypeLogin {
		return nil, singleton.Localizer.ErrorT("unauthorized")
	}
	return startOAuth2(c, provider, model.RTypeLogin, 0, "")
}

// Binding is initiated only on an authenticated, CSRF-protected POST route.
// @Summary Start OAuth2 account binding
// @Produce json
// @Param provider path string true "provider"
// @Success 200 {object} model.Oauth2LoginResponse
// @Router /api/v1/oauth2/{provider}/bind [post]
func oauth2bindRedirect(c *gin.Context) (*model.Oauth2LoginResponse, error) {
	userID, keyID, ok := adminSession(c)
	if !ok {
		return nil, singleton.Localizer.ErrorT("unauthorized")
	}
	return startOAuth2(c, c.Param("provider"), model.RTypeBind, userID, keyID)
}

func startOAuth2(c *gin.Context, provider string, action model.Oauth2LoginType, userID uint64, keyID string) (*model.Oauth2LoginResponse, error) {
	o2confRaw, has := singleton.Conf.Oauth2[provider]
	if !has {
		return nil, singleton.Localizer.ErrorT("provider not found")
	}
	redirectURL := getRedirectURL(c)
	if redirectURL == "" {
		return nil, fmt.Errorf("OAuth2 requires HTTPS and an explicitly configured DashboardHost or ReservedHosts origin")
	}
	o2conf := o2confRaw.Setup(redirectURL)

	randomString, err := utils.GenerateRandomString(32)
	if err != nil {
		return nil, err
	}
	state, stateKey := randomString[:16], randomString[16:]
	singleton.Cache.Set(fmt.Sprintf("%s%s", model.CacheKeyOauth2State, stateKey), &model.Oauth2State{
		Action:      action,
		UserID:      userID,
		SessionKey:  keyID,
		Provider:    provider,
		State:       state,
		RedirectURL: redirectURL,
	}, 5*time.Minute)

	url := o2conf.AuthCodeURL(state, oauth2.AccessTypeOnline)
	writeOauth2StateCookie(c, stateKey)

	return &model.Oauth2LoginResponse{Redirect: url}, nil
}

// The only accepted OAuth state cookie is host-prefixed and Secure.
const oauth2StateCookieName = "__Host-nz-o2s"

func writeOauth2StateCookie(c *gin.Context, stateKey string) {
	c.SetSameSite(http.SameSiteLaxMode)
	c.SetCookie(oauth2StateCookieName, stateKey, 5*60, "/", "", true, true)
}

// @Summary Unbind Oauth2
// @Description Unbind Oauth2
// @Accept json
// @Produce json
// @Param provider path string true "provider"
// @Success 200 {object} any
// @Router /api/v1/oauth2/{provider}/unbind [post]
func unbindOauth2(c *gin.Context) (any, error) {
	provider := c.Param("provider")
	if provider == "" {
		return nil, singleton.Localizer.ErrorT("provider is required")
	}
	_, has := singleton.Conf.Oauth2[provider]
	if !has {
		return nil, singleton.Localizer.ErrorT("provider not found")
	}
	provider = strings.ToLower(provider)

	u := c.MustGet(model.CtxKeyAuthorizedUser).(*model.User)
	operationNotPermitted := singleton.Localizer.ErrorT("operation not permitted")
	err := singleton.DB.Transaction(func(tx *gorm.DB) error {
		query := tx.Where("provider = ? AND user_id = ?", provider, u.ID)
		if !u.RejectPassword {
			return query.Delete(&model.Oauth2Bind{}).Error
		}

		// The delete and the check for another login method must be one atomic
		// statement. Otherwise concurrent unbinds of two providers can both pass
		// a separate count check and leave an OAuth-only account with no login.
		otherProvider := tx.Model(&model.Oauth2Bind{}).
			Select("1").
			Where("user_id = ? AND provider <> ?", u.ID, provider).
			Limit(1)
		result := query.Where("EXISTS (?)", otherProvider).Delete(&model.Oauth2Bind{})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return operationNotPermitted
		}
		return nil
	})
	if err != nil {
		if err == operationNotPermitted {
			return nil, err
		}
		return nil, newGormError("%v", err)
	}

	return nil, nil
}

// @Summary Oauth2 Callback
// @Description Oauth2 Callback
// @Accept json
// @Produce json
// @Param state query string true "state"
// @Param code query string true "code"
// @Success 200 {object} model.CommonResponse[any]
// @Router /api/v1/oauth2/callback [get]
func oauth2callback(jwtConfig *jwt.GinJWTMiddleware) func(c *gin.Context) (any, error) {
	return func(c *gin.Context) (any, error) {
		callbackData := &model.Oauth2Callback{
			State: c.Query("state"),
			Code:  c.Query("code"),
		}

		state, err := verifyState(c, callbackData.State)
		if err != nil {
			return nil, err
		}

		o2confRaw, has := singleton.Conf.Oauth2[state.Provider]
		if !has {
			return nil, singleton.Localizer.ErrorT("provider not found")
		}

		realip := c.GetString(model.CtxKeyRealIPStr)
		if callbackData.Code == "" {
			model.BlockIP(singleton.DB, realip, model.WAFBlockReasonTypeBruteForceOauth2, model.BlockIDToken)
			return nil, singleton.Localizer.ErrorT("code is required")
		}

		openId, err := exchangeOpenId(c, o2confRaw, callbackData, state.RedirectURL)
		if err != nil {
			model.BlockIP(singleton.DB, realip, model.WAFBlockReasonTypeBruteForceOauth2, model.BlockIDToken)
			return nil, err
		}
		if strings.TrimSpace(openId) == "" {
			model.BlockIP(singleton.DB, realip, model.WAFBlockReasonTypeBruteForceOauth2, model.BlockIDToken)
			return nil, fmt.Errorf("oauth2 user info returned an empty user ID")
		}

		var bind model.Oauth2Bind
		state.Provider = strings.ToLower(state.Provider)
		switch state.Action {
		case model.RTypeBind:
			// Revalidate after the provider round trip. A revoked or demoted
			// session must not be able to commit a binding.
			if !bindingSessionMatches(c, state) {
				return nil, singleton.Localizer.ErrorT("unauthorized")
			}
			err := singleton.DB.Transaction(func(tx *gorm.DB) error {
				var session model.JWTSession
				if err := tx.First(&session, "key_id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?", state.SessionKey, state.UserID, time.Now()).Error; err != nil {
					return err
				}
				var user model.User
				if err := tx.First(&user, state.UserID).Error; err != nil {
					return err
				}
				if !user.Role.IsAdmin() || user.TokenVersion != session.TokenVersion {
					return fmt.Errorf("unauthorized")
				}
				result := tx.Where("provider = ? AND open_id = ?", state.Provider, openId).First(&bind)
				if result.Error == nil {
					if bind.UserID != state.UserID {
						return fmt.Errorf("oauth2 identity already bound to a different user")
					}
					return nil
				}
				if result.Error != gorm.ErrRecordNotFound {
					return result.Error
				}
				return tx.Create(&model.Oauth2Bind{UserID: state.UserID, Provider: state.Provider, OpenID: openId}).Error
			})
			if err != nil {
				return nil, newGormError("%v", err)
			}
			// Binding changes credentials, not the authenticated session.
			c.Redirect(http.StatusFound, "/dashboard/profile?oauth2=true")
			return nil, errNoop
		default:
			if err := singleton.DB.Where("provider = ? AND open_id = ?", state.Provider, openId).First(&bind).Error; err != nil {
				return nil, singleton.Localizer.ErrorT("oauth2 user not binded yet")
			}
		}

		var bindUser model.User
		if err := singleton.DB.First(&bindUser, bind.UserID).Error; err != nil {
			return nil, newGormError("%v", err)
		}
		if !bindUser.Role.IsAdmin() {
			return nil, singleton.Localizer.ErrorT("unauthorized")
		}
		claims, err := issueJWTSession(c, &bindUser, singleton.Conf.JWTTimeout)
		if err != nil {
			return nil, err
		}
		tokenString, expire, err := jwtConfig.TokenGenerator(claims)
		if err != nil {
			return nil, err
		}

		setSessionCookie(c, tokenString, expire)
		c.Redirect(http.StatusFound, "/dashboard/login?oauth2=true")

		return nil, errNoop
	}
}

func exchangeOpenId(c *gin.Context, o2confRaw *model.Oauth2Config,
	callbackData *model.Oauth2Callback, redirectURL string) (string, error) {
	o2conf := o2confRaw.Setup(redirectURL)

	otk, err := o2conf.Exchange(c, callbackData.Code)
	if err != nil {
		return "", err
	}
	oauth2client := o2conf.Client(c, otk)
	resp, err := oauth2client.Get(o2confRaw.UserInfoURL)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return "", fmt.Errorf("oauth2 user info returned HTTP status %d", resp.StatusCode)
	}
	const maxUserInfoBodySize = 1 << 20
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxUserInfoBodySize+1))
	if err != nil {
		return "", err
	}
	if len(body) > maxUserInfoBodySize {
		return "", fmt.Errorf("oauth2 user info response exceeds %d bytes", maxUserInfoBodySize)
	}
	if o2confRaw.UserIDPath == "" {
		return "", fmt.Errorf("oauth2 user ID path is required")
	}
	userID := gjson.GetBytes(body, o2confRaw.UserIDPath)
	if !userID.Exists() || strings.TrimSpace(userID.String()) == "" {
		return "", fmt.Errorf("oauth2 user info did not contain a non-empty user ID")
	}

	return userID.String(), nil
}

// Serialize the cache check and removal; go-cache's independent Get/Delete
// operations alone would allow two concurrent callbacks to consume one state.
var oauth2StateMu sync.Mutex

func bindingSessionMatches(c *gin.Context, state *model.Oauth2State) bool {
	userID, keyID, ok := adminSession(c)
	return ok && userID == state.UserID && keyID == state.SessionKey
}

func verifyState(c *gin.Context, state string) (*model.Oauth2State, error) {
	redirectURL := getRedirectURL(c)
	if redirectURL == "" {
		return nil, singleton.Localizer.ErrorT("invalid state key")
	}
	stateKey, err := c.Cookie(oauth2StateCookieName)
	if err != nil || state == "" {
		return nil, singleton.Localizer.ErrorT("invalid state key")
	}
	cacheKey := fmt.Sprintf("%s%s", model.CacheKeyOauth2State, stateKey)
	oauth2StateMu.Lock()
	defer oauth2StateMu.Unlock()
	istate, ok := singleton.Cache.Get(cacheKey)
	oauth2State, typed := istate.(*model.Oauth2State)
	if !ok || !typed || oauth2State == nil || oauth2State.State != state || oauth2State.RedirectURL != redirectURL {
		return nil, singleton.Localizer.ErrorT("invalid state key")
	}
	if oauth2State.Action != model.RTypeLogin && (oauth2State.Action != model.RTypeBind || !bindingSessionMatches(c, oauth2State)) {
		return nil, singleton.Localizer.ErrorT("unauthorized")
	}
	singleton.Cache.Delete(cacheKey)
	c.SetSameSite(http.SameSiteLaxMode)
	c.SetCookie(oauth2StateCookieName, "", -1, "/", "", true, true)
	copy := *oauth2State
	return &copy, nil
}
