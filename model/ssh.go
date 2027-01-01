package model

type SSHSetting struct {
	ServerID    uint64 `gorm:"primaryKey;autoIncrement:false" json:"-"`
	Enabled     bool   `gorm:"index" json:"enabled"`
	Locations   string `json:"locations"`
	GroupID     uint64 `json:"group_id"`
	Revision    string `json:"-"`
	Since       int64  `json:"-"`
	NotifySince int64  `json:"-"`
	Scanned     int64  `json:"scanned"`
	Warning     string `json:"warning"`
}

type SSHLogin struct {
	ID       uint64 `gorm:"primaryKey" json:"id"`
	ServerID uint64 `gorm:"uniqueIndex:ssh_event" json:"-"`
	At       int64  `gorm:"uniqueIndex:ssh_event;index" json:"at"`
	User     string `gorm:"uniqueIndex:ssh_event" json:"user"`
	IP       string `gorm:"uniqueIndex:ssh_event" json:"ip"`
	Port     uint32 `gorm:"uniqueIndex:ssh_event" json:"port"`
	Method   string `json:"method"`
	Region   string `json:"region"`
	Status   string `gorm:"index" json:"status"`
	Delivery string `gorm:"index" json:"delivery"`
	RetryAt  int64  `json:"-"`
}
