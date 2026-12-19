package model

import "testing"

func kinds(segments []OpenWrtSegment) []string {
	out := make([]string, 0, len(segments))
	for _, segment := range segments {
		out = append(out, segment.Kind)
	}
	return out
}

func TestBuildOpenWrtTimelineUnknownWinsOverSessions(t *testing.T) {
	sessions := []OpenWrtSession{{Mac: "aa:bb:cc:dd:ee:ff", StartedAt: 100, EndedAt: 500}}
	gaps := []OpenWrtGap{{StartedAt: 200, EndedAt: 300}}
	segments := BuildOpenWrtTimeline(sessions, gaps, 0, 600)

	want := []OpenWrtSegment{
		{Start: 0, End: 100, Kind: OpenWrtSegmentOffline},
		{Start: 100, End: 200, Kind: OpenWrtSegmentOnline},
		{Start: 200, End: 300, Kind: OpenWrtSegmentUnknown},
		{Start: 300, End: 500, Kind: OpenWrtSegmentOnline},
		{Start: 500, End: 600, Kind: OpenWrtSegmentOffline},
	}
	if len(segments) != len(want) {
		t.Fatalf("segments = %v, want %v", segments, want)
	}
	for i := range want {
		if segments[i] != want[i] {
			t.Fatalf("segment %d = %+v, want %+v", i, segments[i], want[i])
		}
	}
}

func TestBuildOpenWrtTimelineClipsToWindow(t *testing.T) {
	// 会话跨越窗口左边界，窗口外的时间不参与统计。
	sessions := []OpenWrtSession{{Mac: "aa", StartedAt: 50, EndedAt: 150}}
	segments := BuildOpenWrtTimeline(sessions, nil, 100, 200)
	if len(segments) != 2 {
		t.Fatalf("segments = %v", segments)
	}
	if segments[0] != (OpenWrtSegment{Start: 100, End: 150, Kind: OpenWrtSegmentOnline}) {
		t.Fatalf("first segment = %+v", segments[0])
	}
	if segments[1] != (OpenWrtSegment{Start: 150, End: 200, Kind: OpenWrtSegmentOffline}) {
		t.Fatalf("second segment = %+v", segments[1])
	}
}

func TestBuildOpenWrtTimelineOngoingSessionStopsAtWindow(t *testing.T) {
	sessions := []OpenWrtSession{{Mac: "aa", StartedAt: 120, Ongoing: true}}
	segments := BuildOpenWrtTimeline(sessions, nil, 100, 200)
	if len(segments) != 2 || segments[0].Kind != OpenWrtSegmentOffline || segments[1].Kind != OpenWrtSegmentOnline {
		t.Fatalf("segments = %v", segments)
	}
	if segments[1].End != 200 {
		t.Fatalf("ongoing session must stop at the window end, got %d", segments[1].End)
	}
}

func TestBuildOpenWrtTimelineEmptyWindowIsUnknownWhenGapCoversIt(t *testing.T) {
	segments := BuildOpenWrtTimeline(nil, []OpenWrtGap{{StartedAt: 0, EndedAt: 500}}, 0, 500)
	if len(segments) != 1 || segments[0].Kind != OpenWrtSegmentUnknown {
		t.Fatalf("segments = %v", segments)
	}
	segments = BuildOpenWrtTimeline(nil, nil, 0, 500)
	if len(segments) != 1 || segments[0].Kind != OpenWrtSegmentOffline {
		t.Fatalf("segments = %v", segments)
	}
	if got := BuildOpenWrtTimeline(nil, nil, 500, 500); got != nil {
		t.Fatalf("empty window must produce no segments, got %v", got)
	}
}

func TestBuildOpenWrtTimelineSplitsAtMidnight(t *testing.T) {
	// 一段跨午夜的会话在两个自然日各自得到完整刻度。
	const day = 86400
	sessions := []OpenWrtSession{{Mac: "aa", StartedAt: day - 3600, EndedAt: day + 3600}}

	first := BuildOpenWrtTimeline(sessions, nil, 0, day)
	if len(first) != 2 || first[0].Kind != OpenWrtSegmentOffline || first[1].Kind != OpenWrtSegmentOnline {
		t.Fatalf("first day = %v", first)
	}
	if first[1].End != day {
		t.Fatalf("first day must end at the day boundary, got %d", first[1].End)
	}

	second := BuildOpenWrtTimeline(sessions, nil, day, 2*day)
	if len(second) != 2 || second[0].Kind != OpenWrtSegmentOnline || second[1].Kind != OpenWrtSegmentOffline {
		t.Fatalf("second day = %v", second)
	}
	if second[0].Start != day || second[0].End != day+3600 {
		t.Fatalf("second day online segment = %+v", second[0])
	}
}

func TestSummarizeOpenWrtDay(t *testing.T) {
	segments := []OpenWrtSegment{
		{Start: 0, End: 100, Kind: OpenWrtSegmentOnline},
		{Start: 100, End: 200, Kind: OpenWrtSegmentUnknown},
		{Start: 200, End: 400, Kind: OpenWrtSegmentOffline},
	}
	summary := SummarizeOpenWrtDay("2026-12-19", 0, 400, segments)
	if summary.OnlineSeconds != 100 || summary.UnknownSeconds != 100 || summary.OfflineSeconds != 200 {
		t.Fatalf("summary = %+v", summary)
	}
	if summary.OnlineRate != 0.25 {
		t.Fatalf("online rate = %v", summary.OnlineRate)
	}
}

func TestBuildOpenWrtTimelineMergesAdjacentSessions(t *testing.T) {
	sessions := []OpenWrtSession{
		{Mac: "aa", StartedAt: 0, EndedAt: 100},
		{Mac: "aa", StartedAt: 100, EndedAt: 200},
	}
	segments := BuildOpenWrtTimeline(sessions, nil, 0, 200)
	if got := kinds(segments); len(got) != 1 || got[0] != OpenWrtSegmentOnline {
		t.Fatalf("segments = %v", segments)
	}
}
