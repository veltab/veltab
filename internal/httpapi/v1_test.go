package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestV1ProfilesUnifiedContract(t *testing.T) {
	srv, handler := newTestServer(t)

	// Unauthenticated /v1/profiles returns 401.
	unauth := httptest.NewRecorder()
	handler.ServeHTTP(unauth, httptest.NewRequest(http.MethodGet, "/v1/profiles", nil))
	if unauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", unauth.Code)
	}

	reqWithKey := func(method, target string, body any) *httptest.ResponseRecorder {
		var buf bytes.Buffer
		if body != nil {
			_ = json.NewEncoder(&buf).Encode(body)
		}
		req := httptest.NewRequest(method, target, &buf)
		req.Header.Set("Authorization", "Bearer vtn_cloud_node_key")
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	// GET /v1/profiles lists profiles.
	listRec := reqWithKey(http.MethodGet, "/v1/profiles", nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("GET /v1/profiles expected 200, got %d: %s", listRec.Code, listRec.Body.String())
	}

	// POST /v1/profiles accepts Cloud field aliases (displayName, language) and defaults to stopped.
	createRec := reqWithKey(http.MethodPost, "/v1/profiles", map[string]any{
		"displayName": "shop-us",
		"timezone":    "America/New_York",
		"language":    "en-US",
	})
	if createRec.Code != http.StatusCreated {
		t.Fatalf("POST /v1/profiles expected 201, got %d: %s", createRec.Code, createRec.Body.String())
	}
	var created struct {
		Profile struct {
			ID       string `json:"id"`
			Name     string `json:"name"`
			Language string `json:"lang"`
		} `json:"profile"`
	}
	if err := json.Unmarshal(createRec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.Profile.Name != "shop-us" || created.Profile.Language != "en-US" {
		t.Fatalf("unexpected created profile: %+v", created.Profile)
	}

	// GET /v1/profiles/{id} returns profile detail.
	getRec := reqWithKey(http.MethodGet, "/v1/profiles/"+created.Profile.ID, nil)
	if getRec.Code != http.StatusOK {
		t.Fatalf("GET /v1/profiles/{id} expected 200, got %d", getRec.Code)
	}

	// PATCH /v1/profiles/{id} accepts language alias.
	patchRec := reqWithKey(http.MethodPatch, "/v1/profiles/"+created.Profile.ID, map[string]any{
		"language": "ja-JP",
	})
	if patchRec.Code != http.StatusOK {
		t.Fatalf("PATCH /v1/profiles/{id} expected 200, got %d: %s", patchRec.Code, patchRec.Body.String())
	}

	// POST /v1/profiles/{id}:lease works via colon custom method.
	leaseRec := reqWithKey(http.MethodPost, "/v1/profiles/"+created.Profile.ID+":lease", map[string]any{
		"action": "acquire",
	})
	if leaseRec.Code != http.StatusOK {
		t.Fatalf("POST :lease expected 200, got %d: %s", leaseRec.Code, leaseRec.Body.String())
	}

	// POST /v1/profiles/{id}:takeoverUrl on a stopped profile is
	// 412 PROFILE_NOT_RUNNING (parity with Cloud); after :start it
	// delegates to takeover-url.
	tkRec := reqWithKey(http.MethodPost, "/v1/profiles/"+created.Profile.ID+":takeoverUrl", map[string]any{
		"mode": "watch",
	})
	if tkRec.Code != http.StatusPreconditionFailed {
		t.Fatalf("POST :takeoverUrl stopped expected 412, got %d: %s", tkRec.Code, tkRec.Body.String())
	}
	installFakeDocker(t, srv)
	startRec := reqWithKey(http.MethodPost, "/v1/profiles/"+created.Profile.ID+":start", map[string]any{})
	if startRec.Code != http.StatusOK {
		t.Fatalf("POST :start expected 200, got %d: %s", startRec.Code, startRec.Body.String())
	}
	tkRec = reqWithKey(http.MethodPost, "/v1/profiles/"+created.Profile.ID+":takeoverUrl", map[string]any{
		"mode": "watch",
	})
	if tkRec.Code != http.StatusOK {
		t.Fatalf("POST :takeoverUrl expected 200, got %d: %s", tkRec.Code, tkRec.Body.String())
	}
	stopRec := reqWithKey(http.MethodPost, "/v1/profiles/"+created.Profile.ID+":stop", map[string]any{})
	if stopRec.Code != http.StatusOK {
		t.Fatalf("POST :stop expected 200, got %d: %s", stopRec.Code, stopRec.Body.String())
	}

	// DELETE /v1/profiles/{id} deletes the profile.
	delRec := reqWithKey(http.MethodDelete, "/v1/profiles/"+created.Profile.ID, nil)
	if delRec.Code != http.StatusOK {
		t.Fatalf("DELETE /v1/profiles/{id} expected 200, got %d: %s", delRec.Code, delRec.Body.String())
	}
}
