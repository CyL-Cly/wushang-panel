package controller

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/CyL-Cly/wushang-panel/model"
)

func TestMaximumTemperature(t *testing.T) {
	tests := []struct {
		name         string
		temperatures []float64
		expected     float64
	}{
		{name: "empty", temperatures: nil, expected: 0},
		{name: "all_negative", temperatures: []float64{-10, -5, -20}, expected: -5},
		{name: "mixed", temperatures: []float64{-10, 4, -2}, expected: 4},
		{name: "single_negative", temperatures: []float64{-7}, expected: -7},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			sensors := make([]model.SensorTemperature, len(test.temperatures))
			for i, temperature := range test.temperatures {
				sensors[i].Temperature = temperature
			}
			require.Equal(t, test.expected, maximumTemperature(sensors))
		})
	}
}
