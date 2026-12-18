package dockerapi

import (
	"context"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSplitImageTag(t *testing.T) {
	cases := []struct{ image, name, tag string }{
		{"ghcr.io/veltab/veltab-browser:adryfish-latest", "ghcr.io/veltab/veltab-browser", "adryfish-latest"},
		{"veltab-browser", "veltab-browser", ""},
		{"localhost:5000/browser:v1", "localhost:5000/browser", "v1"},
		{"ghcr.io/veltab/veltab-browser@sha256:abc", "ghcr.io/veltab/veltab-browser@sha256:abc", ""},
	}
	for _, tc := range cases {
		name, tag := splitImageTag(tc.image)
		if name != tc.name || tag != tc.tag {
			t.Errorf("splitImageTag(%q) = %q, %q; want %q, %q",
				tc.image, name, tag, tc.name, tc.tag)
		}
	}
}

func fakeDocker(t *testing.T, handler http.Handler) *Client {
	t.Helper()
	dir, err := os.MkdirTemp("", "dk")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	socket := filepath.Join(dir, "docker.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: handler}
	go server.Serve(listener)
	t.Cleanup(func() { server.Close() })
	return New(socket)
}

func TestPullImage(t *testing.T) {
	var gotQuery string
	client := fakeDocker(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotQuery = r.URL.RawQuery
		_, _ = w.Write([]byte("{\"status\":\"Pulling\"}\n{\"status\":\"Done\"}\n"))
	}))
	err := client.PullImage(context.Background(),
		"ghcr.io/veltab/veltab-browser:adryfish-latest", "linux/amd64")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"fromImage=ghcr.io%2Fveltab%2Fveltab-browser",
		"tag=adryfish-latest",
		"platform=linux%2Famd64",
	} {
		if !strings.Contains(gotQuery, want) {
			t.Fatalf("query %q missing %q", gotQuery, want)
		}
	}
}

func TestPullImageStreamError(t *testing.T) {
	client := fakeDocker(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("{\"error\":\"manifest unknown\"}\n"))
	}))
	err := client.PullImage(context.Background(), "example.invalid/x:latest", "")
	if err == nil || !strings.Contains(err.Error(), "manifest unknown") {
		t.Fatalf("err = %v", err)
	}
}

func TestListContainers(t *testing.T) {
	client := fakeDocker(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1.44/containers/json" {
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
		_, _ = w.Write([]byte(`[{"Names":["/fp-abc"],"ImageID":"sha256:1","State":"running","NetworkSettings":{"Networks":{"veltab":{"IPAddress":"172.18.0.2"}}}}]`))
	}))
	got, err := client.ListContainers(context.Background(), map[string]string{"fp.managed-by": "veltab"})
	if err != nil {
		t.Fatal(err)
	}
	info := got["fp-abc"]
	if info == nil || !info.State.Running || info.IP("veltab") != "172.18.0.2" {
		t.Fatalf("unexpected info: %+v", info)
	}
}
