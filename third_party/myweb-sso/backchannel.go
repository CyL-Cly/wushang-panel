package sso

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"time"
)

// BackchannelLogoutHandler receives the IdP's signed v1 logout event. Mount it
// outside login middleware at POST /api/sso/backchannel-logout and register its
// absolute HTTPS URL as the client's logout_uri at the IdP.
func BackchannelLogoutHandler(c *Client, store *SessionStore) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.Method != http.MethodPost {
			w.WriteHeader(405)
			return
		}
		if c == nil || store == nil || c.clientSecret == "" {
			w.WriteHeader(503)
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 4096))
		if err != nil {
			w.WriteHeader(400)
			return
		}
		sig, err := hex.DecodeString(r.Header.Get("X-SSO-Signature"))
		mac := hmac.New(sha256.New, []byte(c.clientSecret))
		mac.Write(body)
		if err != nil || !hmac.Equal(sig, mac.Sum(nil)) {
			w.WriteHeader(401)
			return
		}
		var event struct {
			Version  int    `json:"version"`
			EventID  string `json:"event_id"`
			ClientID string `json:"client_id"`
			UserID   string `json:"user_id"`
			IssuedAt int64  `json:"issued_at"`
		}
		if json.Unmarshal(body, &event) != nil || event.Version != 1 || len(event.EventID) != 64 || event.UserID == "" || event.ClientID != c.clientID {
			w.WriteHeader(400)
			return
		}
		if _, err := hex.DecodeString(event.EventID); err != nil {
			w.WriteHeader(400)
			return
		}
		issued := time.UnixMilli(event.IssuedAt)
		now := time.Now()
		if issued.Before(now.Add(-5*time.Minute)) || issued.After(now.Add(5*time.Minute)) {
			w.WriteHeader(401)
			return
		}
		store.mu.Lock()
		defer store.mu.Unlock()
		if store.logoutEvents == nil {
			store.logoutEvents = map[string]time.Time{}
		}
		for id, expiry := range store.logoutEvents {
			if now.After(expiry) {
				delete(store.logoutEvents, id)
			}
		}
		if _, replay := store.logoutEvents[event.EventID]; replay {
			w.WriteHeader(204)
			return
		}
		store.logoutEvents[event.EventID] = now.Add(10 * time.Minute)
		if store.logoutCutoffs == nil {
			store.logoutCutoffs = map[string]time.Time{}
		}
		for userID, cutoff := range store.logoutCutoffs {
			if cutoff.Before(now.Add(-10 * time.Minute)) {
				delete(store.logoutCutoffs, userID)
			}
		}
		if issued.After(store.logoutCutoffs[event.UserID]) {
			store.logoutCutoffs[event.UserID] = issued
		}
		for sid, sess := range store.sessions {
			if sess.UserID == event.UserID && sess.CreatedAt.UnixMilli() <= event.IssuedAt {
				delete(store.sessions, sid)
			}
		}
		w.WriteHeader(204)
	})
}
