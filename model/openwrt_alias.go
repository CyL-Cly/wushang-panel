package model

import "time"

// OpenWrtClientAlias 保存管理员为 OpenWrt 客户端设置的自定义别名、分类覆盖与备注。
// 与路由器上报的 OpenWrtClientProfile 分开存储，因此 DHCP 主机名刷新与上报重放
// 永远不会覆盖这些人工标注；MAC 统一存规范化后的小写冒号格式。
type OpenWrtClientAlias struct {
	ID        uint64    `gorm:"primaryKey" json:"id,omitempty"`
	CreatedAt time.Time `gorm:"<-:create" json:"created_at,omitempty"`
	UpdatedAt time.Time `gorm:"autoUpdateTime" json:"updated_at"`
	ServerID  uint64    `gorm:"uniqueIndex:idx_open_wrt_client_alias_server_mac,priority:1" json:"server_id"`
	Mac       string    `gorm:"size:32;uniqueIndex:idx_open_wrt_client_alias_server_mac,priority:2" json:"mac"`
	Alias     string    `gorm:"size:64" json:"alias"`
	// Category 为空表示不覆盖自动分类，否则取 smart_home/speaker/phone/tablet/laptop/network/unknown。
	Category string `gorm:"size:32" json:"category"`
	Note     string `gorm:"size:256" json:"note"`
}

func (OpenWrtClientAlias) TableName() string { return "open_wrt_client_aliases" }
