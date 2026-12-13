package store

import (
	"sync"
	"testing"
)

func TestStoreConcurrentProfileUpdates(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := s.AddProfile(&Profile{ID: "p1", Name: "alpha", Extensions: []string{"ext0"}}); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(2)
		go func() {
			defer wg.Done()
			for j := 0; j < 20; j++ {
				p := s.ProfileByIDOrName("p1")
				if p != nil {
					_ = len(p.Extensions)
				}
				_ = s.Profiles()
			}
		}()
		go func() {
			defer wg.Done()
			for j := 0; j < 10; j++ {
				_, _ = s.UpdateProfile("p1", func(p *Profile) error {
					p.Extensions = append([]string{"ext0"}, "ext1")
					p.Timezone = "UTC"
					return nil
				})
			}
		}()
	}
	wg.Wait()
}
