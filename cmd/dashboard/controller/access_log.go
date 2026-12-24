package controller

import (
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

// sensitiveQueryKeys are query parameters that carry credential material:
// OAuth2 authorization codes and state, SSO tickets and bearer tokens. Their
// values must never reach the access log, even though the code itself is
// short-lived and single-use.
var sensitiveQueryKeys = map[string]struct{}{
	"code":          {},
	"state":         {},
	"token":         {},
	"access_token":  {},
	"id_token":      {},
	"refresh_token": {},
	"code_verifier": {},
	"client_secret": {},
	"secret":        {},
	"ticket":        {},
	"password":      {},
	"signature":     {},
}

// redactSensitiveQuery replaces the values of credential-bearing query
// parameters. An unparsable query cannot be inspected safely, so it is dropped
// entirely instead of being logged verbatim.
func redactSensitiveQuery(rawQuery string) string {
	if rawQuery == "" {
		return rawQuery
	}

	values, err := url.ParseQuery(rawQuery)
	if err != nil {
		return "redacted"
	}

	redacted := false
	for key := range values {
		if _, sensitive := sensitiveQueryKeys[strings.ToLower(key)]; !sensitive {
			continue
		}
		for i := range values[key] {
			values[key][i] = "REDACTED"
		}
		redacted = true
	}
	if !redacted {
		return rawQuery
	}
	return values.Encode()
}

// accessLogFormatter mirrors gin's default layout without ANSI colours and
// redacts credential-bearing query values, so OAuth2/SSO callbacks cannot leak
// authorization codes or state into the dashboard log.
func accessLogFormatter(param gin.LogFormatterParams) string {
	path := param.Path
	if idx := strings.IndexByte(path, '?'); idx >= 0 {
		path = path[:idx+1] + redactSensitiveQuery(path[idx+1:])
	}

	latency := param.Latency
	switch {
	case latency > time.Minute:
		latency = latency.Truncate(time.Second * 10)
	case latency > time.Second:
		latency = latency.Truncate(time.Millisecond * 10)
	case latency > time.Millisecond:
		latency = latency.Truncate(time.Microsecond * 10)
	}

	return fmt.Sprintf("[GIN] %v | %3d | %13v | %15s | %-7s %s\n%s",
		param.TimeStamp.Format("2006/01/02 - 15:04:05"),
		param.StatusCode,
		latency,
		param.ClientIP,
		param.Method,
		path,
		param.ErrorMessage,
	)
}
