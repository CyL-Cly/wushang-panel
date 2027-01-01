package model

type AccessIP struct {
	ServerID  uint64 `gorm:"primaryKey;autoIncrement:false;index:idx_access_visits,priority:1;index:idx_access_map,priority:1,where:region <> ''" json:"-"`
	IP        string `gorm:"primaryKey;index:idx_access_map,priority:3" json:"ip"`
	Visits    int64  `gorm:"index:idx_access_visits,priority:2;index:idx_access_map,priority:4" json:"visits"`
	Region    string `gorm:"index:idx_access_map,priority:2" json:"region"`
	FirstSeen int64  `json:"first_seen"`
	LastSeen  int64  `json:"last_seen"`
}

type AccessSetting struct {
	ServerID         uint64 `gorm:"primaryKey;autoIncrement:false" json:"-"`
	Enabled          bool   `json:"enabled"`
	Offline          bool   `json:"offline"`
	Revision         string `json:"-"`
	ResetID          string `json:"-"`
	EffectiveOffline bool   `json:"effective_offline"`
	Forced           bool   `json:"forced"`
	Database         string `json:"database"`
	Processed        int64  `json:"processed"`
	Warning          string `json:"warning"`
}
