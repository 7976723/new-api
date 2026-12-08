package setting

import (
	"github.com/QuantumNous/new-api/common"
)

// MagpieChannelInstance is one configured magpie instance that backs a
// channel in the "channel account usage" dashboard panel. Adding a row here
// is the only step needed to show a new channel's data; it requires no code
// change or rebuild.
type MagpieChannelInstance struct {
	Name    string `json:"name"`
	BaseURL string `json:"base_url"`
	ReadKey string `json:"read_key,omitempty"`
}

var ChannelAccountsMagpieInstances = make([]MagpieChannelInstance, 0)

func UpdateChannelAccountsMagpieInstancesByJsonString(jsonString string) error {
	instances := make([]MagpieChannelInstance, 0)
	if err := common.UnmarshalJsonStr(jsonString, &instances); err != nil {
		return err
	}
	ChannelAccountsMagpieInstances = instances
	return nil
}

func ChannelAccountsMagpieInstances2JsonString() string {
	jsonBytes, err := common.Marshal(ChannelAccountsMagpieInstances)
	if err != nil {
		common.SysLog(common.LogText("error marshalling channel accounts magpie instances: %s", err.Error()))
		return "[]"
	}
	return string(jsonBytes)
}
