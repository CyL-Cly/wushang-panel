package model

import "time"

type Pairing struct {
	ID        string `gorm:"primaryKey"`
	Digest    string `gorm:"uniqueIndex" json:"-"`
	Name      string
	ExpiresAt time.Time
}
type Device struct {
	ServerID               uint64 `gorm:"primaryKey;autoIncrement:false"`
	Digest                 string `gorm:"uniqueIndex" json:"-"`
	SecurityUpdateRequired bool   `gorm:"not null;default:false" json:"-"`
}
type Operation struct {
	ID        string    `gorm:"primaryKey" json:"id"`
	ServerID  uint64    `gorm:"index" json:"server_id"`
	Action    string    `json:"action"`
	Target    string    `json:"target"`
	Status    string    `json:"status"`
	CreatedAt time.Time `gorm:"index" json:"created_at"`
}
