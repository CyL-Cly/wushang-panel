package sso

// App-local session support (recorder-style integration).
//
// Pattern: contact the IdP exactly ONCE — validate the access token via
// userinfo at login/exchange — then mint an in-memory session (sid) carried
// by an HttpOnly cookie. Every subsequent request is a LOCAL map lookup with
// ZERO IdP traffic. This is the recommended integration for browser apps;
// Middleware/Validate are for bearer/API-gateway scenarios instead.

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// DefaultSessionTTL is used when NewSessionStore receives a non-positive ttl.
const DefaultSessionTTL = 7 * 24 * time.Hour

// DefaultSessionCookieName is the cookie name used when cfg/argument is empty.
const DefaultSessionCookieName = "sso_sid"

// LocalSession is an app-side session minted after ONE userinfo call.
// AccessToken is kept in server memory only — it is never serialized to the
// client, never set as a cookie, and never echoed back by any handler here.
type LocalSession struct {
	UserID      string
	Username    string
	AccessToken string // memory only
	CreatedAt   time.Time
	ExpiresAt   time.Time
}

// SessionStore holds local sessions keyed by sid. Safe for concurrent use.
// Expired entries are removed lazily on access; no background sweeper runs.
type SessionStore struct {
	mu            sync.RWMutex
	sessions      map[string]*LocalSession
	ttl           time.Duration
	logoutEvents  map[string]time.Time
	logoutCutoffs map[string]time.Time
}

// NewSessionStore returns a SessionStore with the given per-session TTL
// (DefaultSessionTTL when ttl <= 0).
func NewSessionStore(ttl time.Duration) *SessionStore {
	if ttl <= 0 {
		ttl = DefaultSessionTTL
	}
	return &SessionStore{
		sessions: make(map[string]*LocalSession),
		ttl:      ttl,
	}
}

// CreateFromToken validates accessToken against the IdP userinfo endpoint
// exactly once, then mints a 32-byte (hex) sid. On IdP rejection or network
// failure it returns an error and NO session is created (fail-closed).
func (s *SessionStore) CreateFromToken(ctx context.Context, c *Client, accessToken string) (string, *LocalSession, error) {
	started := time.Now()
	if accessToken == "" {
		return "", nil, fmt.Errorf("sso: access token is required")
	}
	if c == nil {
		return "", nil, fmt.Errorf("sso: client is required")
	}
	// The one and only IdP call on this path.
	id, err := c.Validate(ctx, accessToken)
	if err != nil {
		return "", nil, fmt.Errorf("sso: session creation rejected: %w", err)
	}
	if id == nil || id.UserID == "" {
		return "", nil, fmt.Errorf("sso: IdP userinfo missing user_id")
	}
	sid, err := randomSID()
	if err != nil {
		return "", nil, err
	}
	now := time.Now()
	sess := &LocalSession{
		UserID:      id.UserID,
		Username:    id.Username,
		AccessToken: accessToken,
		CreatedAt:   started,
		ExpiresAt:   now.Add(s.ttl),
	}
	s.mu.Lock()
	if cutoff := s.logoutCutoffs[id.UserID]; !cutoff.IsZero() && started.UnixMilli() <= cutoff.UnixMilli() {
		s.mu.Unlock()
		return "", nil, fmt.Errorf("sso: login superseded by logout")
	}
	s.sessions[sid] = sess
	s.mu.Unlock()
	cp := *sess
	return sid, &cp, nil
}

// Get returns a copy of the session for sid, or nil when absent or expired.
// Expired entries are deleted on access (lazy expiry). Local map lookup only —
// this never performs IdP I/O.
func (s *SessionStore) Get(sid string) *LocalSession {
	if sid == "" {
		return nil
	}
	s.mu.RLock()
	sess, ok := s.sessions[sid]
	s.mu.RUnlock()
	if !ok {
		return nil
	}
	if !time.Now().Before(sess.ExpiresAt) {
		s.Delete(sid)
		return nil
	}
	cp := *sess
	return &cp
}

// Delete removes the session for sid (no-op when absent).
func (s *SessionStore) Delete(sid string) {
	if sid == "" {
		return
	}
	s.mu.Lock()
	delete(s.sessions, sid)
	s.mu.Unlock()
}

// RevokeAndDelete best-effort revokes the stored access token at the IdP and
// always deletes the local session, regardless of revoke outcome.
func (s *SessionStore) RevokeAndDelete(ctx context.Context, c *Client, sid string) {
	sess := s.Get(sid)
	s.Delete(sid)
	if sess == nil || c == nil {
		return
	}
	// Best-effort: the IdP may already have dropped the token.
	_ = c.Revoke(ctx, &Token{AccessToken: sess.AccessToken})
}

// Len returns the number of live (non-expired-removed) entries. Test/ops helper.
func (s *SessionStore) Len() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.sessions)
}

func randomSID() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("sso: random: %w", err)
	}
	return hex.EncodeToString(buf), nil
}

// ---- middleware ----

// SessionMiddlewareConfig configures SessionMiddleware.
type SessionMiddlewareConfig struct {
	Store *SessionStore
	// CookieName is the session cookie name; empty selects "sso_sid".
	CookieName string
	// CookieSecure sets the Secure flag on the session cookie. Enable in
	// production (HTTPS); the zero value keeps plain-HTTP local dev working.
	CookieSecure bool
	// PublicPaths reports requests that pass without a session (login page,
	// callback, /api/sso/* minting routes, static assets, ...). nil means
	// every request requires a session.
	PublicPaths func(r *http.Request) bool
	// OnMissing handles requests without a valid session. nil sends the
	// standard 401 JSON body {"ok":false,"error":"unauthorized"}.
	OnMissing func(w http.ResponseWriter, r *http.Request)
}

// SessionMiddleware authenticates requests from the app-local session cookie
// only: per-request work is a single map lookup and it NEVER calls the IdP
// (no userinfo, no network). For bearer/API-gateway auth see Middleware.
func SessionMiddleware(cfg SessionMiddlewareConfig) func(http.Handler) http.Handler {
	name := sessionCookieName(cfg.CookieName)
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if cfg.PublicPaths != nil && cfg.PublicPaths(r) {
				next.ServeHTTP(w, r)
				return
			}
			var sid string
			if ck, err := r.Cookie(name); err == nil {
				sid = ck.Value
			}
			if sess := cfg.Store.Get(sid); sess != nil {
				next.ServeHTTP(w, r.WithContext(withSession(r.Context(), sess)))
				return
			}
			if cfg.OnMissing != nil {
				cfg.OnMissing(w, r)
				return
			}
			writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		})
	}
}

type sessionContextKey struct{}

func withSession(ctx context.Context, s *LocalSession) context.Context {
	return context.WithValue(ctx, sessionContextKey{}, s)
}

// SessionFromContext returns the LocalSession set by SessionMiddleware, if any.
func SessionFromContext(ctx context.Context) (*LocalSession, bool) {
	s, ok := ctx.Value(sessionContextKey{}).(*LocalSession)
	return s, ok && s != nil
}

// ---- HTTP handlers (recorder-style /api/sso/*) ----

// ExchangeHandler implements POST /api/sso/exchange: body
// {"accessToken":"..."} → ONE userinfo validation → Set-Cookie sid →
// {"user":{"userId","username"},"expiresAt":<unix ms>}. Failure → 401, never
// fail-open. The IdP token is not stored anywhere except in the session map.
func ExchangeHandler(c *Client, store *SessionStore, cookieName string, cookieSecure bool) http.HandlerFunc {
	name := sessionCookieName(cookieName)
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", http.MethodPost)
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
			return
		}
		var body struct {
			AccessToken string `json:"accessToken"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, maxBodyBytes)).Decode(&body); err != nil || strings.TrimSpace(body.AccessToken) == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "缺少 accessToken"})
			return
		}
		sid, sess, err := store.CreateFromToken(r.Context(), c, body.AccessToken)
		if err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"error": err.Error()})
			return
		}
		sessionSetCookie(w, name, sid, int(time.Until(sess.ExpiresAt)/time.Second), cookieSecure)
		writeJSON(w, http.StatusOK, map[string]any{
			"user":      map[string]string{"userId": sess.UserID, "username": sess.Username},
			"expiresAt": sess.ExpiresAt.UnixMilli(),
		})
	}
}

// MeHandler implements GET /api/sso/me: local session introspection from the
// cookie. The response never includes the IdP access token.
func MeHandler(store *SessionStore, cookieName string) http.HandlerFunc {
	name := sessionCookieName(cookieName)
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", http.MethodGet)
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
			return
		}
		var sid string
		if ck, err := r.Cookie(name); err == nil {
			sid = ck.Value
		}
		sess := store.Get(sid)
		if sess == nil {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"user":      map[string]string{"userId": sess.UserID, "username": sess.Username},
			"expiresAt": sess.ExpiresAt.UnixMilli(),
		})
	}
}

// LogoutHandler implements POST /api/sso/logout: best-effort IdP revoke of
// the stored access token, local session destroy, cookie clear, {"ok":true}.
func LogoutHandler(c *Client, store *SessionStore, cookieName string, cookieSecure bool) http.HandlerFunc {
	name := sessionCookieName(cookieName)
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", http.MethodPost)
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
			return
		}
		var sid string
		if ck, err := r.Cookie(name); err == nil {
			sid = ck.Value
		}
		store.RevokeAndDelete(r.Context(), c, sid)
		// MaxAge -1 tells Go to emit "Max-Age: 0" — deletes the cookie.
		sessionSetCookie(w, name, "", -1, cookieSecure)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// SessionHandlers mounts the three recorder-style routes on one mux:
//
//	POST /api/sso/exchange
//	GET  /api/sso/me
//	POST /api/sso/logout
//
// Prefer the individual ExchangeHandler/MeHandler/LogoutHandler for custom
// routing/composition.
func SessionHandlers(c *Client, store *SessionStore, cookieName string, cookieSecure bool) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("POST /api/sso/exchange", ExchangeHandler(c, store, cookieName, cookieSecure))
	mux.Handle("GET /api/sso/me", MeHandler(store, cookieName))
	mux.Handle("POST /api/sso/logout", LogoutHandler(c, store, cookieName, cookieSecure))
	mux.Handle("POST /api/sso/backchannel-logout", BackchannelLogoutHandler(c, store))
	return mux
}

func sessionCookieName(name string) string {
	if strings.TrimSpace(name) == "" {
		return DefaultSessionCookieName
	}
	return name
}

func sessionSetCookie(w http.ResponseWriter, name, value string, maxAge int, secure bool) {
	http.SetCookie(w, &http.Cookie{
		Name:     name,
		Value:    value,
		Path:     "/",
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
