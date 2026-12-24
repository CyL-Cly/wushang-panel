package controller

import (
	"bytes"
	"compress/zlib"
	"math/rand"
	"testing"

	"github.com/stretchr/testify/require"
	"google.golang.org/protobuf/proto"

	pb "github.com/CyL-Cly/wushang-panel/protocol"
)

func openWrtReportFrame() *pb.Frame {
	report := &pb.OpenWrtReport{Boot: "boot-0001", Seq: 42, At: 1766000000}
	system := &pb.OpenWrtSystem{Model: "MediaTek MT7988A", Hostname: "router0", Firmware: "OpenWrt 25.12"}
	report.Network = &pb.OpenWrtNetwork{System: system}
	for i := 0; i < 24; i++ {
		report.Network.Clients = append(report.Network.Clients, &pb.OpenWrtClient{
			Mac:         "aa:bb:cc:dd:ee:0" + string(rune('0'+i%10)),
			Name:        "device-" + string(rune('a'+i%26)),
			Ip:          "192.168.1." + string(rune('0'+i%10)),
			Kind:        "wifi",
			Online:      i%3 != 0,
			Radio:       "radio0",
			Band:        "5G",
			Ssid:        "wushang-lan",
			Connection:  "802.11ax",
			OnlineSince: int64(1766000000 - i*60),
			LastSeen:    1766000000,
			FirstSeen:   1765900000,
		})
	}
	return &pb.Frame{Body: &pb.Frame_OpenwrtReport{OpenwrtReport: report}}
}

func randomFrame(size int) *pb.Frame {
	r := rand.New(rand.NewSource(20261224))
	data := make([]byte, size)
	r.Read(data)
	// High-entropy bytes are the only payload zlib cannot shrink; a string
	// field would have to stay valid UTF-8 and would still compress.
	return &pb.Frame{Body: &pb.Frame_Compressed{Compressed: &pb.CompressedFrame{Data: data, RawSize: uint32(size)}}}
}

func zlibPack(t testing.TB, raw []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	w := zlib.NewWriter(&buf)
	_, err := w.Write(raw)
	require.NoError(t, err)
	require.NoError(t, w.Close())
	return buf.Bytes()
}

func TestEncodeFrameSkipsSmallFrames(t *testing.T) {
	f := &pb.Frame{Body: &pb.Frame_Heartbeat{Heartbeat: 1}}
	wire, err := encodeFrame(f, true)
	require.NoError(t, err)
	raw, err := proto.Marshal(f)
	require.NoError(t, err)
	require.Equal(t, raw, wire)
	out, err := decodeFrame(wire)
	require.NoError(t, err)
	require.Nil(t, out.GetCompressed())
	require.Equal(t, uint64(1), out.GetHeartbeat())
}

func TestEncodeFrameSkipsIncompressiblePayload(t *testing.T) {
	f := randomFrame(4096)
	raw, err := proto.Marshal(f)
	require.NoError(t, err)
	wire, err := encodeFrame(f, true)
	require.NoError(t, err)
	require.Equal(t, raw, wire)
}

func TestEncodeFrameCompressesLargeFrames(t *testing.T) {
	f := openWrtReportFrame()
	raw, err := proto.Marshal(f)
	require.NoError(t, err)
	require.GreaterOrEqual(t, len(raw), compressMinBytes)
	wire, err := encodeFrame(f, true)
	require.NoError(t, err)
	require.Less(t, len(wire), len(raw))
	t.Logf("raw=%d wire=%d ratio=%.3f", len(raw), len(wire), float64(len(wire))/float64(len(raw)))
	out, err := decodeFrame(wire)
	require.NoError(t, err)
	require.True(t, proto.Equal(f, out))
}

func TestEncodeFrameHonoursNegotiation(t *testing.T) {
	f := openWrtReportFrame()
	raw, err := proto.Marshal(f)
	require.NoError(t, err)
	wire, err := encodeFrame(f, false)
	require.NoError(t, err)
	require.Equal(t, raw, wire)
}

func TestDecodeFrameRejectsInflateBomb(t *testing.T) {
	bomb := zlibPack(t, make([]byte, 8<<20))
	wire, err := proto.Marshal(&pb.Frame{Body: &pb.Frame_Compressed{Compressed: &pb.CompressedFrame{Data: bomb, RawSize: 8 << 20}}})
	require.NoError(t, err)
	_, err = decodeFrame(wire)
	require.Error(t, err)

	// A raw_size within the limit but smaller than the stream is a lie.
	inner := openWrtReportFrame()
	raw, err := proto.Marshal(inner)
	require.NoError(t, err)
	wire, err = proto.Marshal(&pb.Frame{Body: &pb.Frame_Compressed{Compressed: &pb.CompressedFrame{Data: zlibPack(t, raw), RawSize: uint32(len(raw)) - 1}}})
	require.NoError(t, err)
	_, err = decodeFrame(wire)
	require.Error(t, err)

	wire, err = proto.Marshal(&pb.Frame{Body: &pb.Frame_Compressed{Compressed: &pb.CompressedFrame{Data: zlibPack(t, raw), RawSize: 0}}})
	require.NoError(t, err)
	_, err = decodeFrame(wire)
	require.Error(t, err)
}

func TestDecodeFrameRejectsNestedCompression(t *testing.T) {
	inner, err := encodeFrame(openWrtReportFrame(), true)
	require.NoError(t, err)
	carrier := new(pb.Frame)
	require.NoError(t, proto.Unmarshal(inner, carrier))
	require.NotNil(t, carrier.GetCompressed())
	nested, err := proto.Marshal(&pb.Frame{Body: &pb.Frame_Compressed{Compressed: &pb.CompressedFrame{Data: zlibPack(t, inner), RawSize: uint32(len(inner))}}})
	require.NoError(t, err)
	_, err = decodeFrame(nested)
	require.Error(t, err)
}

func TestDecodeFrameRejectsGarbage(t *testing.T) {
	_, err := decodeFrame([]byte{0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff})
	require.Error(t, err)
	wire, err := proto.Marshal(&pb.Frame{Body: &pb.Frame_Compressed{Compressed: &pb.CompressedFrame{Data: []byte("not zlib at all"), RawSize: 1024}}})
	require.NoError(t, err)
	_, err = decodeFrame(wire)
	require.Error(t, err)
}

func TestDecodeFrameAcceptsLegacyFrames(t *testing.T) {
	f := openWrtReportFrame()
	raw, err := proto.Marshal(f)
	require.NoError(t, err)
	out, err := decodeFrame(raw)
	require.NoError(t, err)
	require.True(t, proto.Equal(f, out))
}

func TestDecodeFrameReadsPooledReaderRepeatedly(t *testing.T) {
	f := openWrtReportFrame()
	wire, err := encodeFrame(f, true)
	require.NoError(t, err)
	for i := 0; i < 8; i++ {
		out, err := decodeFrame(wire)
		require.NoError(t, err)
		require.True(t, proto.Equal(f, out))
	}
	// A truncated stream must not poison the pool for the next frame.
	truncated := wire[:len(wire)-3]
	_, err = decodeFrame(truncated)
	require.Error(t, err)
	out, err := decodeFrame(wire)
	require.NoError(t, err)
	require.True(t, proto.Equal(f, out))
}

func TestNegotiateCapabilities(t *testing.T) {
	require.Empty(t, negotiateCapabilities(nil))
	require.Empty(t, negotiateCapabilities([]string{"update-check-v1", "openwrt-dashboard-v1"}))
	require.Equal(t, []string{capFrameZlib, capIdleHeartbeat}, negotiateCapabilities([]string{"update-check-v1", capIdleHeartbeat, capFrameZlib}))
	require.Equal(t, []string{capFrameZlib}, negotiateCapabilities([]string{capFrameZlib}))
	require.Equal(t, []string{capIdleHeartbeat}, negotiateCapabilities([]string{capIdleHeartbeat}))
	require.Greater(t, idleReadTimeout, legacyReadTimeout)
}
