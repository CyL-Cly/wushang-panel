package model

import "time"

type AppStoreApp struct {
	Common

	Slug             string `gorm:"uniqueIndex;size:64;not null" json:"slug"`
	Name             string `gorm:"size:128;not null" json:"name"`
	Version          string `gorm:"size:64;not null" json:"version"`
	Category         string `gorm:"size:64;default:'通用'" json:"category"`
	Description      string `gorm:"type:text" json:"description"`
	Homepage         string `gorm:"size:512" json:"homepage"`
	Arch             string `gorm:"size:128" json:"arch"`
	InstallType      string `gorm:"size:16;default:'script'" json:"install_type"`
	InstallCommand   string `gorm:"type:text;not null" json:"install_command"`
	UninstallCommand string `gorm:"type:text" json:"uninstall_command"`
	CheckPath        string `gorm:"size:256" json:"check_path"`
	ServiceName      string `gorm:"size:128" json:"service_name"`
	Enabled          bool   `gorm:"default:true" json:"enabled"`
	SortOrder        int    `gorm:"default:0" json:"sort_order"`
}

type AppStoreAppForm struct {
	Slug             string `json:"slug"`
	Name             string `json:"name"`
	Version          string `json:"version"`
	Category         string `json:"category"`
	Description      string `json:"description"`
	Homepage         string `json:"homepage"`
	Arch             string `json:"arch"`
	InstallType      string `json:"install_type"`
	InstallCommand   string `json:"install_command"`
	UninstallCommand string `json:"uninstall_command"`
	CheckPath        string `json:"check_path"`
	ServiceName      string `json:"service_name"`
	Enabled          *bool  `json:"enabled"`
	SortOrder        int    `json:"sort_order"`
}

type AppStoreCatalog struct {
	SchemaVersion int                  `json:"schema_version"`
	Name          string               `json:"name"`
	UpdatedAt     time.Time            `json:"updated_at"`
	Apps          []AppStoreCatalogApp `json:"apps"`
}

type AppStoreCatalogApp struct {
	InstallSHA256    string    `json:"install_sha256"`
	UninstallSHA256  string    `json:"uninstall_sha256,omitempty"`
	ID               string    `json:"id"`
	Name             string    `json:"name"`
	Version          string    `json:"version"`
	Category         string    `json:"category"`
	Description      string    `json:"description"`
	Homepage         string    `json:"homepage,omitempty"`
	Arch             []string  `json:"arch,omitempty"`
	InstallType      string    `json:"install_type"`
	InstallCommand   string    `json:"install_command"`
	InstallScriptURL string    `json:"install_script_url"`
	UninstallCommand string    `json:"uninstall_command,omitempty"`
	CheckPath        string    `json:"check_path,omitempty"`
	ServiceName      string    `json:"service_name,omitempty"`
	UpdatedAt        time.Time `json:"updated_at"`
}
