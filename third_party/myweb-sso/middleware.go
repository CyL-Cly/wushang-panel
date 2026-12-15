package sso

import (
	"context"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
)

const (
	// TokenCookieName stores the access token after CompleteCallback.
	TokenCookieName = "sso_token"
	// PKCECookieName stores state+verifier between RequireLogin and CompleteCallback.
	PKCECookieName = "sso_pkce"

	pkceCookieMaxAge = 600 // seconds; the authorize round-trip should not outlive this
)

type contextKey int

const identityKey contextKey = 1

// IdentityFromContext returns the Identity set by Middleware, if any.
func IdentityFromContext(ctx context.Context) (*Identity, bool) {
	id, ok := ctx.Value(identityKey).(*Identity)
	return id, ok && id != nil
}

// WithIdentity stores id in ctx (used by Middleware; exported for testing
// and for handlers that construct identities themselves).
func WithIdentity(ctx context.Context, id *Identity) context.Context {
	return context.WithValue(ctx, identityKey, id)
}

// MiddlewareConfig configures Middleware.
//
// NOTE: Middleware authenticates by calling the IdP userinfo endpoint on
// EVERY request (one IdP HTTP round trip per request). That is appropriate
// for bearer-token / API-gateway scenarios (machine clients, mobile apps,
// a gateway fronting many services). For browser apps, prefer the
// app-local session flow in session.go: SessionStore.CreateFromToken once
// at login, then SessionMiddleware + SessionHandlers — zero IdP traffic
// after login.
type MiddlewareConfig struct {
	Client *Client
	// CookieName optionally names a cookie whose value is accepted as a
	// bearer token when no Authorization header is present.
	CookieName string
	// ErrorHandler is called on missing/invalid credentials. Defaults to a
	// 401 JSON body {"ok":false,"error":"unauthorized"}.
	ErrorHandler func(w http.ResponseWriter, r *http.Request, err error)
}

// Middleware is a net/http middleware that resolves the caller's Identity
// from an Authorization: Bearer header (or the configured cookie) via the
// userinfo endpoint, stores it in the request context, and calls next.
//
// It performs ONE IdP userinfo HTTP call PER REQUEST — see MiddlewareConfig
// for when that is (and is not) the right tool. Browser apps should use
// SessionMiddleware instead: it validates against the IdP only once (at
// token→session exchange) and then serves requests from a local session map.
func Middleware(cfg MiddlewareConfig) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var err error
			if tok := bearerFromRequest(r, cfg.CookieName); tok == "" {
				err = &OAuthError{Code: "unauthorized", Description: "missing bearer token", Status: http.StatusUnauthorized}
			} else if id, verr := cfg.Client.Validate(r.Context(), tok); verr != nil {
				err = verr
			} else {
				next.ServeHTTP(w, r.WithContext(WithIdentity(r.Context(), id)))
				return
			}
			eh := cfg.ErrorHandler
			if eh == nil {
				eh = DefaultErrorHandler
			}
			eh(w, r, err)
		})
	}
}

// DefaultErrorHandler writes the standard 401 JSON rejection.
func DefaultErrorHandler(w http.ResponseWriter, r *http.Request, err error) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusUnauthorized)
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "unauthorized"})
}

// bearerFromRequest extracts a bearer token from the Authorization header
// (case-insensitive scheme) or, when cookieName is set, from that cookie.
func bearerFromRequest(r *http.Request, cookieName string) string {
	if h := r.Header.Get("Authorization"); h != "" {
		const prefix = "bearer "
		if len(h) > len(prefix) && strings.EqualFold(h[:len(prefix)], prefix) {
			return strings.TrimSpace(h[len(prefix):])
		}
	}
	if cookieName != "" {
		if ck, err := r.Cookie(cookieName); err == nil && ck.Value != "" {
			return ck.Value
		}
	}
	return ""
}

// pkceState is the RequireLogin cookie payload linking the browser round-trip
// to the pending exchange.
type pkceState struct {
	State    string `json:"state"`
	Verifier string `json:"verifier"`
}

// RequireLogin serves server-rendered apps: when the request carries a valid
// token (Authorization header or the sso_token cookie) it calls next;
// otherwise it 302s to the IdP authorize URL and stores state+verifier in the
// sso_pkce cookie (Secure, HttpOnly, SameSite=Lax). After the IdP redirects
// back, the app routes the callback to CompleteCallback.
//
// NOTE: this flow keeps the IdP access token in the sso_token cookie and
// validates it against userinfo on every request. For browser apps prefer
// the app-local session flow (session.go): exchange the token for a session
// once via SessionStore.CreateFromToken / SessionHandlers and use
// SessionMiddleware afterwards.
func (c *Client) RequireLogin(redirectURI string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if tok := bearerFromRequest(r, TokenCookieName); tok != "" {
			if _, err := c.Validate(r.Context(), tok); err == nil {
				next.ServeHTTP(w, r)
				return
			}
		}
		state, err := randomToken()
		if err != nil {
			http.Error(w, "sso: "+err.Error(), http.StatusInternalServerError)
			return
		}
		pair, err := NewPKCE()
		if err != nil {
			http.Error(w, "sso: "+err.Error(), http.StatusInternalServerError)
			return
		}
		authURL, _, err := c.AuthCodeURL(state, redirectURI, pair)
		if err != nil {
			http.Error(w, "sso: "+err.Error(), http.StatusInternalServerError)
			return
		}
		payload, err := json.Marshal(pkceState{State: state, Verifier: pair.Verifier})
		if err != nil {
			http.Error(w, "sso: "+err.Error(), http.StatusInternalServerError)
			return
		}
		http.SetCookie(w, &http.Cookie{
			Name:     PKCECookieName,
			Value:    base64.RawURLEncoding.EncodeToString(payload),
			Path:     "/",
			MaxAge:   pkceCookieMaxAge,
			Secure:   true,
			HttpOnly: true,
			SameSite: http.SameSiteLaxMode,
		})
		http.Redirect(w, r, authURL, http.StatusFound)
	})
}

// CompleteCallback handles the IdP redirect back to redirect_uri: it verifies
// the state against the sso_pkce cookie, exchanges the code, sets the
// sso_token cookie, clears the sso_pkce cookie, and redirects to the rd query
// parameter (normalized to a relative path, default "/").
func (c *Client) CompleteCallback(w http.ResponseWriter, r *http.Request, redirectURI string) error {
	q := r.URL.Query()
	if e := q.Get("error"); e != "" {
		return &OAuthError{Code: e, Description: q.Get("error_description"), Status: http.StatusUnauthorized}
	}
	code, state := q.Get("code"), q.Get("state")
	ck, err := r.Cookie(PKCECookieName)
	if err != nil || ck.Value == "" {
		return fmt.Errorf("sso: missing %s cookie", PKCECookieName)
	}
	raw, err := base64.RawURLEncoding.DecodeString(ck.Value)
	if err != nil {
		return fmt.Errorf("sso: malformed %s cookie", PKCECookieName)
	}
	var st pkceState
	if err := json.Unmarshal(raw, &st); err != nil || st.State == "" || st.Verifier == "" {
		return fmt.Errorf("sso: malformed %s cookie payload", PKCECookieName)
	}
	if subtle.ConstantTimeCompare([]byte(st.State), []byte(state)) != 1 {
		return fmt.Errorf("sso: state mismatch")
	}
	tok, err := c.Exchange(r.Context(), code, redirectURI, &PKCE{Verifier: st.Verifier})
	if err != nil {
		return err
	}

	maxAge := 0 // session cookie when the IdP did not send expires_in
	if tok.ExpiresIn > 0 {
		maxAge = tok.ExpiresIn
	}
	http.SetCookie(w, &http.Cookie{
		Name:     TokenCookieName,
		Value:    tok.AccessToken,
		Path:     "/",
		MaxAge:   maxAge,
		Secure:   true,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	})
	http.SetCookie(w, &http.Cookie{
		Name:     PKCECookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		Secure:   true,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	})
	http.Redirect(w, r, relativePath(q.Get("rd")), http.StatusFound)
	return nil
}
