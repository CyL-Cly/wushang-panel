package controller

import (
	"errors"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/goccy/go-json"
	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/storesign"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

const (
	defaultAppStoreName   = "Wushang 官方应用商店"
	defaultAppStoreOrigin = "https://wushang.dagongren.tech"
	maxInstallScriptBytes = 65536
)

var (
	appStoreSlugRe        = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)
	appStoreCheckPathRe   = regexp.MustCompile(`^/[A-Za-z0-9._/@+-]+$`)
	appStoreServiceNameRe = regexp.MustCompile(`^[A-Za-z0-9@._-]+$`)
	appStoreArchRe        = regexp.MustCompile(`^[a-z0-9_+-]+$`)
)

func registerAppStorePublic(r *gin.Engine) {
	r.GET("/app-store/apps.json", serveAppStoreCatalog)
	r.GET("/app-store/scripts/:slug", serveAppStoreScript)
}

func appStoreOrigin() (string, error) {
	origin := strings.TrimSuffix(strings.TrimSpace(singleton.Conf.AppStorePublicOrigin), "/")
	if origin == "" {
		return defaultAppStoreOrigin, nil
	}
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || origin != "https://"+u.Host {
		return "", errors.New("invalid app_store_public_origin")
	}
	return origin, nil
}

func signedStoreResponse(c *gin.Context, slug string, body []byte) bool {
	var bundle storesign.Bundle
	raw, err := os.ReadFile(os.Getenv("WUSHANG_STORE_SIGNATURE_FILE"))
	if err == nil && json.Unmarshal(raw, &bundle) == nil {
		// Both halves must verify: a release without a valid post-quantum
		// signature is never served.
		if classical, pq, ok := bundle.Verify(slug, body); ok {
			c.Header("X-Wushang-Signature", classical)
			c.Header("X-Wushang-Signature-Pq", pq)
			return true
		}
	}
	c.Header("Cache-Control", "no-store")
	c.String(http.StatusServiceUnavailable, "store release not signed")
	return false
}

func parseArchList(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	seen := make(map[string]struct{}, len(parts))
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		token := strings.ToLower(strings.TrimSpace(p))
		if token == "" {
			continue
		}
		if _, dup := seen[token]; dup {
			continue
		}
		seen[token] = struct{}{}
		out = append(out, token)
	}
	return out
}

func serveAppStoreCatalog(c *gin.Context) { serveCatalog(c, false) }

func serveAppStoreDraft(c *gin.Context) {
	if !callerIsAdmin(c) {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	serveCatalog(c, true)
}

func serveCatalog(c *gin.Context, draft bool) {
	var rows []model.AppStoreApp
	if err := singleton.DB.Where("enabled = ?", true).Order("sort_order ASC, id ASC").Find(&rows).Error; err != nil {
		c.JSON(http.StatusInternalServerError, newErrorResponse(errors.New("failed to load app store catalog")))
		return
	}

	origin, err := appStoreOrigin()
	if err != nil {
		c.AbortWithStatus(http.StatusServiceUnavailable)
		return
	}
	var latest time.Time
	apps := make([]model.AppStoreCatalogApp, 0, len(rows))
	for _, row := range rows {
		if row.UpdatedAt.After(latest) {
			latest = row.UpdatedAt
		}
		installType := row.InstallType
		if installType != "command" && installType != "script" {
			installType = "script"
		}
		apps = append(apps, model.AppStoreCatalogApp{
			ID:               row.Slug,
			Name:             row.Name,
			Version:          row.Version,
			Category:         row.Category,
			Description:      row.Description,
			Homepage:         row.Homepage,
			Arch:             parseArchList(row.Arch),
			InstallType:      installType,
			InstallCommand:   storesign.Script(row.InstallCommand),
			InstallSHA256:    storesign.Digest(storesign.Script(row.InstallCommand)),
			InstallScriptURL: origin + "/app-store/scripts/" + row.Slug + ".sh",
			UninstallCommand: storesign.Script(row.UninstallCommand),
			UninstallSHA256:  storesign.Digest(storesign.Script(row.UninstallCommand)),
			CheckPath:        row.CheckPath,
			ServiceName:      row.ServiceName,
			UpdatedAt:        row.UpdatedAt.UTC(),
		})
	}
	if latest.IsZero() {
		latest = time.Unix(0, 0).UTC()
	} else {
		latest = latest.UTC()
	}

	catalog := model.AppStoreCatalog{
		SchemaVersion: 2,
		Name:          defaultAppStoreName,
		UpdatedAt:     latest,
		Apps:          apps,
	}
	body, err := json.Marshal(catalog)
	if err != nil {
		c.JSON(http.StatusInternalServerError, newErrorResponse(errors.New("failed to encode app store catalog")))
		return
	}

	if draft {
		c.Header("Cache-Control", "no-store")
		c.Header("Content-Disposition", "attachment; filename=apps.json")
		c.Data(http.StatusOK, "application/json; charset=utf-8", body)
		return
	}
	if !signedStoreResponse(c, "", body) {
		return
	}
	etag := weakETag(body)
	c.Header("ETag", etag)
	c.Header("Cache-Control", "public, max-age=60")
	c.Header("X-Content-Type-Options", "nosniff")
	if etagMatches(c.Request.Header.Get("If-None-Match"), etag) {
		c.Status(http.StatusNotModified)
		return
	}
	c.Data(http.StatusOK, "application/json; charset=utf-8", body)
}

func serveAppStoreScript(c *gin.Context) {
	slug := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(c.Param("slug"))), ".sh")
	if !appStoreSlugRe.MatchString(slug) {
		c.String(http.StatusNotFound, "not found\n")
		return
	}
	var app model.AppStoreApp
	if err := singleton.DB.Where("slug = ? AND enabled = ?", slug, true).First(&app).Error; err != nil {
		c.String(http.StatusNotFound, "not found\n")
		return
	}
	body := storesign.Script(app.InstallCommand)
	if !signedStoreResponse(c, slug, []byte(body)) {
		return
	}
	c.Header("Content-Security-Policy", "sandbox")
	c.Header("Cache-Control", "public, max-age=60")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Content-Disposition", `inline; filename="`+app.Slug+`.sh"`)
	c.Data(http.StatusOK, "text/x-shellscript; charset=utf-8", []byte(body))
}

func validateAppStoreForm(form *model.AppStoreAppForm) error {
	form.Slug = strings.ToLower(strings.TrimSpace(form.Slug))
	if !appStoreSlugRe.MatchString(form.Slug) {
		return errors.New("软件标识需为 1-64 位小写字母、数字、- 或 _，且以字母或数字开头")
	}

	form.Name = strings.TrimSpace(form.Name)
	if n := utf8.RuneCountInString(form.Name); n < 1 || n > 128 || strings.ContainsAny(form.Name, "\r\n") {
		return errors.New("软件名称需为 1-128 个字符且不能包含换行符")
	}

	form.Version = strings.TrimSpace(form.Version)
	if n := utf8.RuneCountInString(form.Version); n < 1 || n > 64 || strings.ContainsAny(form.Version, "\r\n") {
		return errors.New("版本号需为 1-64 个字符且不能包含换行符")
	}

	form.Category = strings.TrimSpace(form.Category)
	if form.Category == "" {
		form.Category = "通用"
	} else if n := utf8.RuneCountInString(form.Category); n > 64 || strings.ContainsAny(form.Category, "\r\n") {
		return errors.New("分类长度不能超过 64 个字符且不能包含换行符")
	}

	form.Description = strings.TrimSpace(form.Description)
	if len(form.Description) > 4096 {
		return errors.New("软件简介长度不能超过 4096 字节")
	}

	form.Homepage = strings.TrimSpace(form.Homepage)
	if form.Homepage != "" {
		if len(form.Homepage) > 512 {
			return errors.New("主页链接长度不能超过 512 字符")
		}
		u, err := url.Parse(form.Homepage)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return errors.New("主页链接必须是有效的 http:// 或 https:// URL")
		}
	}

	form.InstallType = strings.ToLower(strings.TrimSpace(form.InstallType))
	if form.InstallType == "" {
		form.InstallType = "script"
	}
	if form.InstallType != "script" && form.InstallType != "command" {
		return errors.New("安装类型只能是 script 或 command")
	}

	form.InstallCommand = strings.TrimSpace(strings.ReplaceAll(form.InstallCommand, "\r\n", "\n"))
	if form.InstallCommand == "" {
		return errors.New("请填写一键安装脚本或命令")
	}
	if len(form.InstallCommand) > maxInstallScriptBytes {
		return errors.New("安装脚本/命令长度不能超过 64 KiB")
	}

	form.UninstallCommand = strings.TrimSpace(strings.ReplaceAll(form.UninstallCommand, "\r\n", "\n"))
	if len(form.UninstallCommand) > maxInstallScriptBytes {
		return errors.New("卸载脚本/命令长度不能超过 64 KiB")
	}

	form.CheckPath = strings.TrimSpace(form.CheckPath)
	if form.CheckPath != "" {
		if len(form.CheckPath) > 256 || !appStoreCheckPathRe.MatchString(form.CheckPath) || strings.Contains(form.CheckPath, "..") {
			return errors.New("检测路径必须是以 / 开头的绝对路径，且不能包含 .. 或非法字符")
		}
	}

	form.ServiceName = strings.TrimSpace(form.ServiceName)
	if form.ServiceName != "" {
		if len(form.ServiceName) > 128 || strings.HasPrefix(form.ServiceName, "-") || !appStoreServiceNameRe.MatchString(form.ServiceName) {
			return errors.New("服务名包含非法字符")
		}
	}

	if strings.TrimSpace(form.Arch) != "" {
		normalized := parseArchList(form.Arch)
		for _, tok := range normalized {
			if !appStoreArchRe.MatchString(tok) {
				return errors.New("架构标识只能包含字母、数字、_、+ 或 -，并用逗号分隔")
			}
		}
		form.Arch = strings.Join(normalized, ",")
	} else {
		form.Arch = ""
	}
	if len(form.Arch) > 128 {
		return errors.New("架构列表长度不能超过 128 字符")
	}

	return nil
}

func listAppStoreApps(c *gin.Context) ([]model.AppStoreApp, error) {
	var apps []model.AppStoreApp
	if err := singleton.DB.Order("sort_order ASC, id ASC").Find(&apps).Error; err != nil {
		return nil, newGormError("%v", err)
	}
	return apps, nil
}

func createAppStoreApp(c *gin.Context) (uint64, error) {
	var form model.AppStoreAppForm
	if err := c.ShouldBindJSON(&form); err != nil {
		return 0, err
	}
	if err := validateAppStoreForm(&form); err != nil {
		return 0, err
	}
	var existing int64
	if err := singleton.DB.Model(&model.AppStoreApp{}).Where("slug = ?", form.Slug).Count(&existing).Error; err != nil {
		return 0, newGormError("%v", err)
	}
	if existing > 0 {
		return 0, errors.New("软件标识已存在，请更换其他标识")
	}
	enabled := true
	if form.Enabled != nil {
		enabled = *form.Enabled
	}
	app := model.AppStoreApp{
		Common:           model.Common{UserID: getUid(c)},
		Slug:             form.Slug,
		Name:             form.Name,
		Version:          form.Version,
		Category:         form.Category,
		Description:      form.Description,
		Homepage:         form.Homepage,
		Arch:             form.Arch,
		InstallType:      form.InstallType,
		InstallCommand:   form.InstallCommand,
		UninstallCommand: form.UninstallCommand,
		CheckPath:        form.CheckPath,
		ServiceName:      form.ServiceName,
		Enabled:          enabled,
		SortOrder:        form.SortOrder,
	}
	if err := singleton.DB.Create(&app).Error; err != nil {
		return 0, newGormError("%v", err)
	}
	return app.ID, nil
}

func updateAppStoreApp(c *gin.Context) (any, error) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil {
		return nil, errors.New("无效的软件 ID")
	}
	var app model.AppStoreApp
	if err := singleton.DB.First(&app, id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, errors.New("软件不存在")
		}
		return nil, newGormError("%v", err)
	}
	var form model.AppStoreAppForm
	if err := c.ShouldBindJSON(&form); err != nil {
		return nil, err
	}
	if err := validateAppStoreForm(&form); err != nil {
		return nil, err
	}
	if form.Slug != app.Slug {
		var existing int64
		if err := singleton.DB.Model(&model.AppStoreApp{}).Where("slug = ? AND id <> ?", form.Slug, id).Count(&existing).Error; err != nil {
			return nil, newGormError("%v", err)
		}
		if existing > 0 {
			return nil, errors.New("软件标识已存在，请更换其他标识")
		}
	}
	enabled := app.Enabled
	if form.Enabled != nil {
		enabled = *form.Enabled
	}
	app.Slug = form.Slug
	app.Name = form.Name
	app.Version = form.Version
	app.Category = form.Category
	app.Description = form.Description
	app.Homepage = form.Homepage
	app.Arch = form.Arch
	app.InstallType = form.InstallType
	app.InstallCommand = form.InstallCommand
	app.UninstallCommand = form.UninstallCommand
	app.CheckPath = form.CheckPath
	app.ServiceName = form.ServiceName
	app.Enabled = enabled
	app.SortOrder = form.SortOrder
	if err := singleton.DB.Save(&app).Error; err != nil {
		return nil, newGormError("%v", err)
	}
	return nil, nil
}

func batchDeleteAppStoreApps(c *gin.Context) (any, error) {
	var ids []uint64
	if err := c.ShouldBindJSON(&ids); err != nil {
		return nil, err
	}
	if len(ids) == 0 {
		return nil, nil
	}
	if err := singleton.DB.Delete(&model.AppStoreApp{}, ids).Error; err != nil {
		return nil, newGormError("%v", err)
	}
	return nil, nil
}
