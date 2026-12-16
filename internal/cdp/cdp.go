// Package cdp is a minimal Chrome DevTools Protocol client.
package cdp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/veltab/veltab/internal/contract"
)

// Page is one browser tab target.
type Page struct {
	ID                   string `json:"id"`
	Title                string `json:"title"`
	URL                  string `json:"url"`
	Type                 string `json:"type"`
	WebSocketDebuggerURL string `json:"webSocketDebuggerUrl"`
}

// ListPages returns page targets from the CDP HTTP endpoint.
func ListPages(ctx context.Context, ip string) ([]Page, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		"http://"+ip+":9222/json/list", nil)
	if err != nil {
		return nil, err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var pages []Page
	if err := json.NewDecoder(resp.Body).Decode(&pages); err != nil {
		return nil, err
	}
	var out []Page
	for _, p := range pages {
		if p.Type == "page" {
			out = append(out, p)
		}
	}
	return out, nil
}

// CreatePage opens a new page target at targetURL. Chrome's
// /json/new endpoint maps the escaped URL directly after "?".
func CreatePage(ctx context.Context, ip, targetURL string) (*Page, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPut,
		"http://"+ip+":9222/json/new?"+url.QueryEscape(targetURL), nil)
	if err != nil {
		return nil, fmt.Errorf("create page: %w", err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("create page: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return nil, fmt.Errorf("create page: status %s", resp.Status)
	}
	var page Page
	if err := json.NewDecoder(resp.Body).Decode(&page); err != nil {
		return nil, fmt.Errorf("create page: decode response: %w", err)
	}
	return &page, nil
}

// ClosePage closes the page target with the given id.
func ClosePage(ctx context.Context, ip, id string) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		"http://"+ip+":9222/json/close/"+url.PathEscape(id), nil)
	if err != nil {
		return fmt.Errorf("close page: %w", err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return fmt.Errorf("close page: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return fmt.Errorf("close page: status %s", resp.Status)
	}
	return nil
}

type callReply struct {
	result json.RawMessage
	err    json.RawMessage
}

// Session is one CDP websocket session.
type Session struct {
	conn    *websocket.Conn
	mu      sync.Mutex
	nextID  int
	pending map[int]chan callReply
	events  map[string][]chan json.RawMessage
	done    chan struct{}
}

// PickWebPage returns the first page target showing real web
// content (http/https), or nil if there is none. Probes that read
// page-visible state (the fingerprint selfcheck) must prefer such
// a page: on about:blank the persona shim's content scripts do
// not run and navigator.deviceMemory is not exposed, so a blank
// first tab reports persona values the user's real tabs never
// see.
func PickWebPage(pages []Page) *Page {
	for i := range pages {
		if strings.HasPrefix(pages[i].URL, "http://") ||
			strings.HasPrefix(pages[i].URL, "https://") {
			return &pages[i]
		}
	}
	return nil
}

// DialPage connects to a page target (first page, or tabID).
func DialPage(ctx context.Context, ip, tabID string) (*Session, error) {
	pages, err := ListPages(ctx, ip)
	if err != nil {
		return nil, err
	}
	var page *Page
	for i := range pages {
		if tabID != "" && pages[i].ID == tabID {
			page = &pages[i]
			break
		}
		if tabID == "" && pages[i].WebSocketDebuggerURL != "" {
			page = &pages[i]
			break
		}
	}
	if page == nil {
		return nil, fmt.Errorf("no page target")
	}
	wsURL := "ws://" + ip + ":9222/devtools/page/" + page.ID
	conn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		return nil, fmt.Errorf("dial cdp: %w", err)
	}
	conn.SetReadLimit(64 << 20)
	s := &Session{
		conn:    conn,
		pending: map[int]chan callReply{},
		events:  map[string][]chan json.RawMessage{},
		done:    make(chan struct{}),
	}
	go s.readLoop()
	return s, nil
}

func (s *Session) readLoop() {
	defer close(s.done)
	for {
		var msg struct {
			ID     int             `json:"id"`
			Method string          `json:"method"`
			Result json.RawMessage `json:"result"`
			Params json.RawMessage `json:"params"`
			Error  json.RawMessage `json:"error"`
		}
		if err := wsjson.Read(context.Background(), s.conn, &msg); err != nil {
			return
		}
		s.mu.Lock()
		if msg.ID != 0 {
			if ch, ok := s.pending[msg.ID]; ok {
				delete(s.pending, msg.ID)
				ch <- callReply{result: msg.Result, err: msg.Error}
			}
		} else if msg.Method != "" {
			for _, ch := range s.events[msg.Method] {
				select {
				case ch <- msg.Params:
				default:
				}
			}
		}
		s.mu.Unlock()
	}
}

// Call invokes a CDP method and decodes the result into out.
func (s *Session) Call(ctx context.Context, method string, params any, out any) error {
	s.mu.Lock()
	s.nextID++
	id := s.nextID
	ch := make(chan callReply, 1)
	s.pending[id] = ch
	s.mu.Unlock()

	cleanup := func() {
		s.mu.Lock()
		delete(s.pending, id)
		s.mu.Unlock()
	}

	request := map[string]any{"id": id, "method": method}
	if params != nil {
		request["params"] = params
	}
	if err := wsjson.Write(ctx, s.conn, request); err != nil {
		cleanup()
		return err
	}
	timer := time.NewTimer(30 * time.Second)
	defer timer.Stop()
	select {
	case reply := <-ch:
		if len(reply.err) > 0 {
			var cdpErr struct {
				Code    int    `json:"code"`
				Message string `json:"message"`
			}
			if json.Unmarshal(reply.err, &cdpErr) == nil && cdpErr.Message != "" {
				return fmt.Errorf("cdp %s error %d: %s", method, cdpErr.Code, cdpErr.Message)
			}
			return fmt.Errorf("cdp %s error: %s", method, string(reply.err))
		}
		if out == nil {
			return nil
		}
		return json.Unmarshal(reply.result, out)
	case <-s.done:
		cleanup()
		return fmt.Errorf("cdp %s: session closed", method)
	case <-ctx.Done():
		cleanup()
		return ctx.Err()
	case <-timer.C:
		cleanup()
		return fmt.Errorf("cdp %s timeout", method)
	}
}

// On registers an event listener channel.
func (s *Session) On(method string) chan json.RawMessage {
	ch := make(chan json.RawMessage, 4)
	s.mu.Lock()
	s.events[method] = append(s.events[method], ch)
	s.mu.Unlock()
	return ch
}

// Evaluate runs JavaScript and returns the JSON value.
func (s *Session) Evaluate(ctx context.Context, expression string) (any, error) {
	var result struct {
		Result struct {
			Value any `json:"value"`
		} `json:"result"`
		ExceptionDetails *struct {
			Text      string `json:"text"`
			Exception struct {
				Description string `json:"description"`
			} `json:"exception"`
		} `json:"exceptionDetails"`
	}
	err := s.Call(ctx, "Runtime.evaluate", map[string]any{
		"expression":    expression,
		"returnByValue": true,
		"awaitPromise":  true,
	}, &result)
	if err != nil {
		return nil, err
	}
	if result.ExceptionDetails != nil {
		desc := result.ExceptionDetails.Exception.Description
		if desc == "" {
			desc = result.ExceptionDetails.Text
		}
		return nil, fmt.Errorf("%s", desc)
	}
	return result.Result.Value, nil
}

// Navigate navigates the session's page to targetURL. Chrome reports a
// navigation failure in the result's errorText rather than as a CDP error.
func (s *Session) Navigate(ctx context.Context, targetURL string) error {
	var result struct {
		FrameID   string `json:"frameId"`
		LoaderID  string `json:"loaderId"`
		ErrorText string `json:"errorText"`
	}
	if err := s.Call(ctx, "Page.navigate", map[string]any{"url": targetURL}, &result); err != nil {
		return err
	}
	if result.ErrorText != "" {
		return fmt.Errorf("page navigate: %s", result.ErrorText)
	}
	return nil
}

// Reload reloads the session's page. The cache parameter is left at its
// default (false), so the reload revalidates the page normally.
func (s *Session) Reload(ctx context.Context) error {
	return s.Call(ctx, "Page.reload", nil, nil)
}

// Screenshot captures a JPEG screenshot.
func (s *Session) Screenshot(ctx context.Context) ([]byte, error) {
	var result struct {
		Data string `json:"data"`
	}
	err := s.Call(ctx, "Page.captureScreenshot", map[string]any{
		"format": "jpeg", "quality": contract.ScreenshotQuality,
	}, &result)
	if err != nil {
		return nil, err
	}
	return decodeBase64(result.Data)
}

// Close ends the session.
func (s *Session) Close() {
	_ = s.conn.Close(websocket.StatusNormalClosure, "")
}
