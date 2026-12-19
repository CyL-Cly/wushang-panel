package model

// Per-router shortcuts outlive client history and are shared by dashboard admins.
type OpenWrtWakeTarget struct {
	ID       uint64 `gorm:"primaryKey" json:"id"`
	ServerID uint64 `gorm:"uniqueIndex:idx_wol_router_mac" json:"-"`
	Mac      string `gorm:"uniqueIndex:idx_wol_router_mac;size:17" json:"mac"`
	Name     string `json:"name"`
}
