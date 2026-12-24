package controller

import (
	"testing"

	"github.com/stretchr/testify/require"
	"google.golang.org/protobuf/proto"

	pb "github.com/CyL-Cly/wushang-panel/protocol"
)

// FuzzDecodeFrame exercises the agent protocol decoder with arbitrary bytes.
//
// decodeFrame is the only entry point for data a (possibly hostile) agent can
// send, so it must never panic, must never hand back a half-decoded frame, and
// must never return a frame that is still compressed (nested compression is
// rejected on purpose).
//
// The seed corpus runs as part of `go test ./...`; a longer run is available
// with `go test ./cmd/dashboard/controller/ -run FuzzDecodeFrame -fuzz FuzzDecodeFrame`.
func FuzzDecodeFrame(f *testing.F) {
	legacy, err := proto.Marshal(&pb.Frame{Body: &pb.Frame_Heartbeat{Heartbeat: 1}})
	if err != nil {
		f.Fatalf("marshal legacy frame: %v", err)
	}
	compressed, err := encodeFrame(openWrtReportFrame(), true)
	if err != nil {
		f.Fatalf("encode compressed frame: %v", err)
	}
	bomb, err := proto.Marshal(&pb.Frame{Body: &pb.Frame_Compressed{Compressed: &pb.CompressedFrame{
		Data:    zlibPack(f, make([]byte, 8<<20)),
		RawSize: 8 << 20,
	}}})
	if err != nil {
		f.Fatalf("marshal inflate bomb: %v", err)
	}

	f.Add(legacy)
	f.Add(compressed)
	f.Add(bomb)
	f.Add([]byte{})
	f.Add([]byte{0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff})
	f.Add(append([]byte{}, legacy[:len(legacy)-1]...))

	f.Fuzz(func(t *testing.T, data []byte) {
		frame, err := decodeFrame(data)
		if err != nil {
			require.Nil(t, frame, "a rejected frame must not be returned")
			return
		}
		require.NotNil(t, frame)
		require.Nil(t, frame.GetCompressed(), "a decoded frame must never stay compressed")

		// A frame that was accepted must stay acceptable when re-encoded.
		wire, err := proto.Marshal(frame)
		require.NoError(t, err)
		again, err := decodeFrame(wire)
		require.NoError(t, err)
		require.NotNil(t, again)
		require.Nil(t, again.GetCompressed())
	})
}
