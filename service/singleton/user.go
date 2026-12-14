package singleton

import (
	"sync"

	"github.com/CyL-Cly/wushang-panel/model"
)

var (
	UserInfoMap map[uint64]model.UserInfo

	UserLock sync.RWMutex
)

func initUser() {
	UserInfoMap = make(map[uint64]model.UserInfo)

	var users []model.User
	DB.Find(&users)

	for _, u := range users {
		UserInfoMap[u.ID] = model.UserInfo{
			Role:     u.Role,
			Username: u.Username,
		}
	}

}

func OnUserUpdate(u *model.User) {
	UserLock.Lock()
	defer UserLock.Unlock()

	if u == nil {
		return
	}

	UserInfoMap[u.ID] = model.UserInfo{
		Role:     u.Role,
		Username: u.Username,
	}
}
