package cdp

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func TestListPagesFiltersPagesAndHandlesErrors(t *testing.T) {
	origTransport := http.DefaultClient.Transport
	t.Cleanup(func() { http.DefaultClient.Transport = origTransport })

	http.DefaultClient.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path != "/json/list" {
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
		body := `[{"id":"p1","type":"page","title":"Home","url":"https://example.com","webSocketDebuggerUrl":"ws://127.0.0.1:9222/devtools/page/p1"},{"id":"bg1","type":"background_page"}]`
		return &http.Response{
			StatusCode: http.StatusOK,
			Body:       io.NopCloser(strings.NewReader(body)),
			Header:     make(http.Header),
		}, nil
	})

	pages, err := ListPages(context.Background(), "127.0.0.1")
	if err != nil {
		t.Fatalf("ListPages: %v", err)
	}
	if len(pages) != 1 || pages[0].ID != "p1" {
		t.Fatalf("pages = %+v, want single p1 page", pages)
	}

	http.DefaultClient.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusOK,
			Body:       io.NopCloser(strings.NewReader("not-json")),
			Header:     make(http.Header),
		}, nil
	})
	if _, err := ListPages(context.Background(), "127.0.0.1"); err == nil {
		t.Fatalf("expected error on invalid JSON")
	}
}

func newTestSession(t *testing.T, handler func(context.Context, *websocket.Conn)) *Session {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer conn.CloseNow()
		handler(r.Context(), conn)
	}))
	t.Cleanup(srv.Close)

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	s := &Session{
		conn:    conn,
		pending: map[int]chan callReply{},
		events:  map[string][]chan json.RawMessage{},
		done:    make(chan struct{}),
	}
	go s.readLoop()
	t.Cleanup(func() {
		_ = conn.CloseNow()
		<-s.done
	})
	return s
}

func TestSessionCallSuccessErrorEventCancelAndClose(t *testing.T) {
	t.Run("success and event", func(t *testing.T) {
		s := newTestSession(t, func(ctx context.Context, conn *websocket.Conn) {
			if err := wsjson.Write(ctx, conn, map[string]any{
				"method": "Page.loadEventFired",
				"params": map[string]any{"timestamp": 42},
			}); err != nil {
				return
			}
			var req struct {
				ID     int    `json:"id"`
				Method string `json:"method"`
			}
			if err := wsjson.Read(ctx, conn, &req); err != nil {
				return
			}
			_ = wsjson.Write(ctx, conn, map[string]any{
				"id":     req.ID,
				"result": map[string]any{"ok": true, "method": req.Method},
			})
			<-ctx.Done()
		})

		evCh := s.On("Page.loadEventFired")
		select {
		case raw := <-evCh:
			if !strings.Contains(string(raw), "42") {
				t.Fatalf("unexpected event payload: %s", raw)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("timed out waiting for event")
		}

		var out struct {
			OK     bool   `json:"ok"`
			Method string `json:"method"`
		}
		if err := s.Call(context.Background(), "Runtime.evaluate", map[string]any{"expression": "1+1"}, &out); err != nil {
			t.Fatalf("Call: %v", err)
		}
		if !out.OK || out.Method != "Runtime.evaluate" {
			t.Fatalf("unexpected result: %+v", out)
		}
	})

	t.Run("cdp error", func(t *testing.T) {
		s := newTestSession(t, func(ctx context.Context, conn *websocket.Conn) {
			var req struct {
				ID int `json:"id"`
			}
			if err := wsjson.Read(ctx, conn, &req); err != nil {
				return
			}
			_ = wsjson.Write(ctx, conn, map[string]any{
				"id":    req.ID,
				"error": map[string]any{"code": -32000, "message": "boom"},
			})
			<-ctx.Done()
		})

		err := s.Call(context.Background(), "Page.navigate", nil, nil)
		if err == nil || !strings.Contains(err.Error(), "boom") {
			t.Fatalf("err = %v, want cdp error with boom", err)
		}
	})

	t.Run("ctx cancel cleans pending", func(t *testing.T) {
		s := newTestSession(t, func(ctx context.Context, conn *websocket.Conn) {
			var req struct {
				ID int `json:"id"`
			}
			_ = wsjson.Read(ctx, conn, &req)
			<-ctx.Done()
		})

		ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
		defer cancel()
		err := s.Call(ctx, "Runtime.evaluate", nil, nil)
		if err == nil {
			t.Fatal("expected context deadline error")
		}
		s.mu.Lock()
		pendingLen := len(s.pending)
		s.mu.Unlock()
		if pendingLen != 0 {
			t.Fatalf("pending = %d, want 0", pendingLen)
		}
	})

	t.Run("peer close reports session closed", func(t *testing.T) {
		s := newTestSession(t, func(ctx context.Context, conn *websocket.Conn) {
			var req struct {
				ID int `json:"id"`
			}
			_ = wsjson.Read(ctx, conn, &req)
			_ = conn.Close(websocket.StatusNormalClosure, "bye")
		})

		err := s.Call(context.Background(), "Page.reload", nil, nil)
		if err == nil || !strings.Contains(err.Error(), "session closed") {
			t.Fatalf("err = %v, want session closed", err)
		}
	})
}

func TestPickWebPage(t *testing.T) {
	blank := Page{ID: "a", URL: "about:blank", Type: "page"}
	web := Page{ID: "b", URL: "https://example.com", Type: "page"}
	web2 := Page{ID: "c", URL: "http://example.org", Type: "page"}
	if got := PickWebPage([]Page{blank, web}); got == nil || got.ID != "b" {
		t.Fatalf("PickWebPage(blank, web) = %v, want page b", got)
	}
	if got := PickWebPage([]Page{web2, web}); got == nil || got.ID != "c" {
		t.Fatalf("PickWebPage(web2, web) = %v, want first web page c", got)
	}
	if got := PickWebPage([]Page{blank}); got != nil {
		t.Fatalf("PickWebPage(blank) = %v, want nil", got)
	}
	if got := PickWebPage(nil); got != nil {
		t.Fatalf("PickWebPage(nil) = %v, want nil", got)
	}
}
