// Package sso is a minimal, stdlib-only OAuth2 Authorization Code (+PKCE)
// client SDK for the sfhk IdP.
//
// Wire contract:
//
//	GET  {issuer}/api/oauth/authorize?response_type=code&client_id=&redirect_uri=&state=&code_challenge=&code_challenge_method=S256
//	POST {issuer}/api/oauth/token    (form-urlencoded)
//	GET  {issuer}/api/oauth/userinfo (Bearer auth)
//	POST {issuer}/api/oauth/revoke   (form: token=)
//	GET  {issuer}/api/oauth/logout?rd=<relative path>
package sso

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	authorizePath = "/api/oauth/authorize"
	tokenPath     = "/api/oauth/token"
	userinfoPath  = "/api/oauth/userinfo"
	revokePath    = "/api/oauth/revoke"
	logoutPath    = "/api/oauth/logout"

	maxBodyBytes = 1 << 20
)

// AuthStyle selects how the client authenticates at the token endpoint.
type AuthStyle int

const (
	// AuthStyleParams sends client_secret in the form body (default).
	AuthStyleParams AuthStyle = iota
	// AuthStyleBasic sends RFC 6749 §2.3.1 HTTP Basic client auth instead.
	AuthStyleBasic
)

// Config configures a Client. Issuer, ClientID and ClientSecret are required.
type Config struct {
	Issuer       string       // required, trailing slash normalized away
	ClientID     string       // required
	ClientSecret string       // required; confidential client secret issued once by the IdP
	HTTPClient   *http.Client // optional, default &http.Client{Timeout: 10s}
	Scope        string       // optional, added to the authorize URL
	AuthStyle    AuthStyle    // token endpoint client auth style, default AuthStyleParams
}

// Client is a safe-for-concurrent-use SSO client.
type Client struct {
	issuer       string
	clientID     string
	clientSecret string
	scope        string
	authStyle    AuthStyle
	httpClient   *http.Client
}

// NewClient validates cfg and returns a Client.
func NewClient(cfg Config) (*Client, error) {
	if strings.TrimSpace(cfg.Issuer) == "" {
		return nil, fmt.Errorf("sso: Issuer is required")
	}
	if strings.TrimSpace(cfg.ClientID) == "" {
		return nil, fmt.Errorf("sso: ClientID is required")
	}
	if strings.TrimSpace(cfg.ClientSecret) == "" {
		return nil, fmt.Errorf("sso: ClientSecret is required")
	}
	issuer := strings.TrimRight(cfg.Issuer, "/")
	if _, err := url.Parse(issuer); err != nil {
		return nil, fmt.Errorf("sso: invalid Issuer: %w", err)
	}
	hc := cfg.HTTPClient
	if hc == nil {
		hc = &http.Client{Timeout: 10 * time.Second}
	}
	return &Client{
		issuer:       issuer,
		clientID:     cfg.ClientID,
		clientSecret: cfg.ClientSecret,
		scope:        cfg.Scope,
		authStyle:    cfg.AuthStyle,
		httpClient:   hc,
	}, nil
}

// WithIssuer returns a client that is identical except for its issuer.
// Credentials, scope and HTTP client are shared. An empty or unparseable
// issuer returns the receiver unchanged.
func (c *Client) WithIssuer(issuer string) *Client {
	issuer = strings.TrimRight(strings.TrimSpace(issuer), "/")
	if issuer == "" || c == nil {
		return c
	}
	if _, err := url.Parse(issuer); err != nil {
		return c
	}
	cp := *c
	cp.issuer = issuer
	return &cp
}

// OAuthError is an OAuth2 protocol error returned by the IdP.
type OAuthError struct {
	Code        string `json:"error"`
	Description string `json:"error_description"`
	Status      int
}

func (e *OAuthError) Error() string {
	var b strings.Builder
	b.WriteString("sso: oauth")
	if e.Code != "" {
		b.WriteString(" " + e.Code)
	}
	if e.Description != "" {
		b.WriteString(": " + e.Description)
	}
	if e.Status != 0 {
		b.WriteString(fmt.Sprintf(" (HTTP %d)", e.Status))
	}
	return b.String()
}

// Token is an access token issued by the IdP.
type Token struct {
	AccessToken string
	TokenType   string
	ExpiresIn   int
	ExpiresAt   time.Time // computed at parse time; zero when no expires_in
	Raw         map[string]any
}

// Valid reports whether the token is non-empty and not expired,
// with a 30s clock skew margin.
func (t *Token) Valid() bool {
	if t == nil || t.AccessToken == "" {
		return false
	}
	if t.ExpiresAt.IsZero() {
		return true
	}
	return time.Now().Before(t.ExpiresAt.Add(-30 * time.Second))
}

// Identity is the authenticated user as reported by the userinfo endpoint.
type Identity struct {
	UserID   string `json:"user_id"`
	Username string `json:"username"`
}

// UnmarshalJSON accepts the field aliases user_id/userId/sub/id and
// username/name, matching the userinfo variants emitted by IdP versions
// (same alias handling as the recorder integration).
func (id *Identity) UnmarshalJSON(data []byte) error {
	var raw map[string]any
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	id.UserID = identityStringField(raw, "user_id", "userId", "sub", "id")
	id.Username = identityStringField(raw, "username", "name")
	return nil
}

func identityStringField(m map[string]any, keys ...string) string {
	for _, k := range keys {
		switch v := m[k].(type) {
		case string:
			if v != "" {
				return v
			}
		case float64:
			return strconv.FormatFloat(v, 'f', -1, 64)
		}
	}
	return ""
}

// AuthCodeURL builds the browser redirect URL for the authorize endpoint.
// state may be empty to generate a random one. If pkce is nil, a new pair is
// generated; the caller must keep the returned PKCE Verifier for Exchange.
func (c *Client) AuthCodeURL(state, redirectURI string, pkce *PKCE) (authURL string, used *PKCE, err error) {
	if redirectURI == "" {
		return "", nil, fmt.Errorf("sso: redirectURI is required")
	}
	if pkce == nil {
		pkce, err = NewPKCE()
		if err != nil {
			return "", nil, err
		}
	}
	if err := validateVerifier(pkce.Verifier); err != nil {
		return "", nil, err
	}
	if state == "" {
		state, err = randomToken()
		if err != nil {
			return "", nil, err
		}
	}
	q := url.Values{
		"response_type":         {"code"},
		"client_id":             {c.clientID},
		"redirect_uri":          {redirectURI},
		"state":                 {state},
		"code_challenge":        {pkce.Challenge},
		"code_challenge_method": {pkce.Method},
	}
	if c.scope != "" {
		q.Set("scope", c.scope)
	}
	return c.issuer + authorizePath + "?" + q.Encode(), pkce, nil
}

// Exchange trades an authorization code (plus the stored PKCE verifier) for a
// Token at the token endpoint.
func (c *Client) Exchange(ctx context.Context, code, redirectURI string, pkce *PKCE) (*Token, error) {
	if code == "" {
		return nil, fmt.Errorf("sso: code is required")
	}
	if pkce == nil || pkce.Verifier == "" {
		return nil, fmt.Errorf("sso: pkce with Verifier is required")
	}
	if err := validateVerifier(pkce.Verifier); err != nil {
		return nil, err
	}
	form := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"redirect_uri":  {redirectURI},
		"client_id":     {c.clientID},
		"code_verifier": {pkce.Verifier},
	}
	switch c.authStyle {
	case AuthStyleBasic:
		// RFC 6749 §2.3.1: client_id/secret are form-urlencoded in Basic auth.
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.issuer+tokenPath,
			strings.NewReader(form.Encode()))
		if err != nil {
			return nil, fmt.Errorf("sso: token request: %w", err)
		}
		req.SetBasicAuth(url.QueryEscape(c.clientID), url.QueryEscape(c.clientSecret))
		return c.doToken(ctx, req)
	default:
		if c.clientSecret != "" {
			form.Set("client_secret", c.clientSecret)
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.issuer+tokenPath,
			strings.NewReader(form.Encode()))
		if err != nil {
			return nil, fmt.Errorf("sso: token request: %w", err)
		}
		return c.doToken(ctx, req)
	}
}

func (c *Client) doToken(ctx context.Context, req *http.Request) (*Token, error) {
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("sso: token request: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBodyBytes))
	if err != nil {
		return nil, fmt.Errorf("sso: token response read: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, parseError(resp.StatusCode, body)
	}
	return parseToken(body)
}

// parseToken decodes a 200 token response. expires_in is accepted as a JSON
// number (encoding/json gives float64) or a numeric string.
func parseToken(body []byte) (*Token, error) {
	var raw map[string]any
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, fmt.Errorf("sso: token response decode: %w", err)
	}
	if code, _ := raw["error"].(string); code != "" {
		desc, _ := raw["error_description"].(string)
		return nil, &OAuthError{Code: code, Description: desc, Status: http.StatusOK}
	}
	at, _ := raw["access_token"].(string)
	if at == "" {
		return nil, fmt.Errorf("sso: token response missing access_token")
	}
	tok := &Token{AccessToken: at, Raw: raw}
	tok.TokenType, _ = raw["token_type"].(string)
	switch v := raw["expires_in"].(type) {
	case float64:
		tok.ExpiresIn = int(v)
	case string:
		if n, err := strconv.Atoi(v); err == nil {
			tok.ExpiresIn = n
		}
	}
	if tok.ExpiresIn > 0 {
		tok.ExpiresAt = time.Now().Add(time.Duration(tok.ExpiresIn) * time.Second)
	}
	return tok, nil
}

// parseError converts a non-2xx (or error-bearing) response into an
// *OAuthError, falling back to a status-based error when the body is not
// OAuth error JSON.
func parseError(status int, body []byte) *OAuthError {
	var oe struct {
		Code        string `json:"error"`
		Description string `json:"error_description"`
	}
	if err := json.Unmarshal(body, &oe); err == nil && oe.Code != "" {
		return &OAuthError{Code: oe.Code, Description: oe.Description, Status: status}
	}
	return &OAuthError{
		Code:        "http_error",
		Description: fmt.Sprintf("HTTP %d %s", status, http.StatusText(status)),
		Status:      status,
	}
}

// UserInfo fetches the Identity for a Token. Each call is one IdP HTTP round
// trip — do not call it per request in request paths; prefer SessionStore for
// app-local sessions.
func (c *Client) UserInfo(ctx context.Context, tok *Token) (*Identity, error) {
	if tok == nil || tok.AccessToken == "" {
		return nil, fmt.Errorf("sso: token with AccessToken is required")
	}
	return c.fetchIdentity(ctx, tok.AccessToken)
}

// Validate checks a raw bearer token string against the userinfo endpoint.
// Each call is one IdP HTTP round trip — intended for bearer/API-gateway
// auth; browser apps should mint an app-local session via
// SessionStore.CreateFromToken (which calls this exactly once) instead.
func (c *Client) Validate(ctx context.Context, bearer string) (*Identity, error) {
	if bearer == "" {
		return nil, fmt.Errorf("sso: bearer token is required")
	}
	return c.fetchIdentity(ctx, bearer)
}

func (c *Client) fetchIdentity(ctx context.Context, accessToken string) (*Identity, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.issuer+userinfoPath, nil)
	if err != nil {
		return nil, fmt.Errorf("sso: userinfo request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Accept", "application/json")
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("sso: userinfo request: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBodyBytes))
	if err != nil {
		return nil, fmt.Errorf("sso: userinfo response read: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, parseError(resp.StatusCode, body)
	}
	var id Identity
	if err := json.Unmarshal(body, &id); err != nil {
		return nil, fmt.Errorf("sso: userinfo response decode: %w", err)
	}
	if id.UserID == "" {
		return nil, fmt.Errorf("sso: userinfo response missing user_id")
	}
	return &id, nil
}

// Revoke invalidates the access token at the IdP.
func (c *Client) Revoke(ctx context.Context, tok *Token) error {
	if tok == nil || tok.AccessToken == "" {
		return fmt.Errorf("sso: token with AccessToken is required")
	}
	form := url.Values{"token": {tok.AccessToken}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.issuer+revokePath,
		strings.NewReader(form.Encode()))
	if err != nil {
		return fmt.Errorf("sso: revoke request: %w", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("sso: revoke request: %w", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, maxBodyBytes))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return parseError(resp.StatusCode, body)
	}
	return nil
}

// LogoutURL returns the IdP logout browser URL. rd must be a relative path
// (or empty); it is normalized to one.
func (c *Client) LogoutURL(rd string) string {
	if rd == "" {
		return c.issuer + logoutPath
	}
	return c.issuer + logoutPath + "?rd=" + url.QueryEscape(relativePath(rd))
}

// relativePath accepts only same-site absolute paths. Backslashes (including
// their percent-encoded form) and control characters are rejected because
// browsers can normalize them into protocol-relative external URLs.
func relativePath(p string) string {
	p = strings.TrimSpace(p)
	if p == "" || strings.Contains(p, "\\") || strings.Contains(strings.ToLower(p), "%5c") {
		return "/"
	}
	for _, r := range p {
		if r < 0x20 || r == 0x7f {
			return "/"
		}
	}
	u, err := url.Parse(p)
	if err != nil || u.IsAbs() || u.Host != "" || u.Scheme != "" || u.Opaque != "" ||
		!strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//") {
		return "/"
	}
	return u.RequestURI()
}

// randomToken returns 16 random bytes hex-encoded.
func randomToken() (string, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("sso: random: %w", err)
	}
	return hex.EncodeToString(buf), nil
}
