package controller

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

func newReviewContext(t *testing.T, method, path, keyID string) (*gin.Context, *httptest.ResponseRecorder) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(method, path, nil)
	if keyID != "" {
		c.Set(jwtClaimKeyID, keyID)
	}
	return c, w
}

// TestReviewRefreshFailure covers a renewal whose database write is rejected
// (locked database, read-only replica, ...). The response must not claim success
// while the stored session validity stays unchanged.
func TestReviewRefreshFailure(t *testing.T) {
	cleanup := setupJWTSessionTest(t)
	defer cleanup()

	ctx := newCtxForUser(0, "1.2.3.4", "ua")
	user := model.User{Common: model.Common{ID: 100}, TokenVersion: 7}
	claims, err := issueJWTSession(ctx, &user, 1)
	require.NoError(t, err)
	keyID := claims[jwtClaimKeyID].(string)

	var before model.JWTSession
	require.NoError(t, singleton.DB.First(&before, "key_id = ?", keyID).Error)

	require.NoError(t, singleton.DB.Exec(`CREATE TRIGGER review_block_renewal BEFORE UPDATE ON jwt_sessions
		WHEN NEW.expires_at > OLD.expires_at
		BEGIN SELECT RAISE(ABORT, 'renewal rejected'); END;`).Error)

	c, w := newReviewContext(t, "POST", "/api/v1/refresh-token", keyID)
	refreshResponse(c, http.StatusOK, "fake-token", time.Now().Add(2*time.Hour))

	require.Equal(t, http.StatusInternalServerError, w.Code)
	var body model.CommonResponse[model.LoginResponse]
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	require.False(t, body.Success, "a renewal that failed to persist must not be reported as success")

	var after model.JWTSession
	require.NoError(t, singleton.DB.First(&after, "key_id = ?", keyID).Error)
	require.WithinDuration(t, before.ExpiresAt, after.ExpiresAt, time.Second,
		"expires_at must stay unchanged when the renewal write failed")
}

// TestReviewRefreshRevokedSessionFails covers a renewal for a session that was
// revoked in the meantime: no row may be updated, so no success may be reported.
func TestReviewRefreshRevokedSessionFails(t *testing.T) {
	cleanup := setupJWTSessionTest(t)
	defer cleanup()

	ctx := newCtxForUser(0, "1.2.3.4", "ua")
	user := model.User{Common: model.Common{ID: 100}, TokenVersion: 7}
	claims, err := issueJWTSession(ctx, &user, 1)
	require.NoError(t, err)
	keyID := claims[jwtClaimKeyID].(string)

	require.NoError(t, singleton.DB.Model(&model.JWTSession{}).
		Where("key_id = ?", keyID).
		Update("revoked_at", time.Now()).Error)

	c, w := newReviewContext(t, "POST", "/api/v1/refresh-token", keyID)
	refreshResponse(c, http.StatusOK, "fake-token", time.Now().Add(2*time.Hour))

	require.Equal(t, http.StatusInternalServerError, w.Code)
	var body model.CommonResponse[model.LoginResponse]
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	require.False(t, body.Success)
}

// TestReviewMemberLogout covers the contract for an authenticated non-admin: it
// must be able to revoke the session it was issued.
func TestReviewMemberLogout(t *testing.T) {
	cleanup := setupJWTSessionTest(t)
	defer cleanup()

	ctx := newCtxForUser(0, "1.2.3.4", "ua")
	user := model.User{Common: model.Common{ID: 100}, Role: model.RoleMember, TokenVersion: 7}
	claims, err := issueJWTSession(ctx, &user, 1)
	require.NoError(t, err)
	keyID := claims[jwtClaimKeyID].(string)

	c, w := newReviewContext(t, "POST", "/api/v2/logout", keyID)
	c.Set(model.CtxKeyAuthorizedUser, &user)

	logoutSession(c)
	// A bare test context never flushes the status on its own.
	c.Writer.WriteHeaderNow()

	require.Equal(t, http.StatusNoContent, w.Code)
	var sess model.JWTSession
	require.NoError(t, singleton.DB.First(&sess, "key_id = ?", keyID).Error)
	require.NotNil(t, sess.RevokedAt, "an authenticated member must be able to revoke its own session")
}

// TestReviewSessionStillValid covers the revalidation a long-lived stream must
// perform: revocation, expiry, a rotated token version and a role change all end
// the connection.
func TestReviewSessionStillValid(t *testing.T) {
	cleanup := setupJWTSessionTest(t)
	defer cleanup()

	ctx := newCtxForUser(0, "1.2.3.4", "ua")
	user := model.User{Common: model.Common{ID: 100}, Role: model.RoleMember, TokenVersion: 7}
	claims, err := issueJWTSession(ctx, &user, 1)
	require.NoError(t, err)
	keyID := claims[jwtClaimKeyID].(string)

	require.True(t, sessionStillValid(keyID, 100, false))
	require.True(t, sessionStillValid("", 0, false), "guest streams have no session to revoke")
	require.False(t, sessionStillValid(keyID, 999, false), "a session belongs to exactly one user")
	require.False(t, sessionStillValid("missing-key", 100, false))

	// Role change must not keep the old privilege level on the open stream.
	require.NoError(t, singleton.DB.Model(&model.User{}).Where("id = ?", 100).Update("role", model.RoleAdmin).Error)
	require.False(t, sessionStillValid(keyID, 100, false), "a privilege change must end the stream")
	require.True(t, sessionStillValid(keyID, 100, true))

	// Token version rotation (password change, forced logout).
	require.NoError(t, singleton.DB.Model(&model.User{}).Where("id = ?", 100).Update("token_version", 8).Error)
	require.False(t, sessionStillValid(keyID, 100, true))

	require.NoError(t, singleton.DB.Model(&model.User{}).Where("id = ?", 100).Update("token_version", 7).Error)

	// Expiry.
	require.NoError(t, singleton.DB.Model(&model.JWTSession{}).
		Where("key_id = ?", keyID).
		Update("expires_at", time.Now().Add(-time.Minute)).Error)
	require.False(t, sessionStillValid(keyID, 100, true))

	// Revocation.
	require.NoError(t, singleton.DB.Model(&model.JWTSession{}).
		Where("key_id = ?", keyID).
		Updates(map[string]interface{}{
			"expires_at": time.Now().Add(time.Hour),
			"revoked_at": time.Now(),
		}).Error)
	require.False(t, sessionStillValid(keyID, 100, true))
}

// TestReviewAccessLogRedactsCredentials covers OAuth2/SSO callbacks: authorization
// codes and state must never be written to the access log.
func TestReviewAccessLogRedactsCredentials(t *testing.T) {
	require.Equal(t, "code=REDACTED&state=REDACTED", redactSensitiveQuery("code=abc&state=xyz"))
	require.Equal(t, "period=1d", redactSensitiveQuery("period=1d"))
	require.Equal(t, "redacted", redactSensitiveQuery("code=%zz"))

	out := accessLogFormatter(gin.LogFormatterParams{
		Path:       "/api/v1/oauth2/callback?code=secret-code&state=secret-state",
		Method:     "GET",
		StatusCode: http.StatusFound,
		TimeStamp:  time.Now(),
		Latency:    time.Millisecond,
	})
	require.NotContains(t, out, "secret-code")
	require.NotContains(t, out, "secret-state")
	require.Contains(t, out, "REDACTED")
}
