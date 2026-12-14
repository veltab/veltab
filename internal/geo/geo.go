// Package geo detects exit-IP geography via HEAD requests to a geo
// endpoint returning x-client-ip / x-client-geo headers, either
// directly or through a profile's authenticated proxy.
package geo

import (
	"context"
	"crypto/tls"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/bradfitz/latlong"
)

// Result is one geo detection.
type Result struct {
	IP        string  `json:"ip"`
	ASN       string  `json:"asn,omitempty"`
	Continent string  `json:"continent,omitempty"`
	Country   string  `json:"country,omitempty"`
	Region    string  `json:"region,omitempty"`
	City      string  `json:"city,omitempty"`
	Latitude  float64 `json:"latitude,omitempty"`
	Longitude float64 `json:"longitude,omitempty"`
	Timezone  string  `json:"timezone,omitempty"`
	Language  string  `json:"lang"`
	ViaProxy  bool    `json:"viaProxy"`
}

var languageByCountry = map[string]string{
	"CA": "en-CA", "US": "en-US", "GB": "en-GB", "AU": "en-AU",
	"HK": "zh-HK", "TW": "zh-TW", "CN": "zh-CN", "SG": "en-SG",
	"JP": "ja-JP", "KR": "ko-KR", "DE": "de-DE", "FR": "fr-FR",
	"ES": "es-ES", "IT": "it-IT", "NL": "nl-NL", "BR": "pt-BR",
	"MX": "es-MX", "IN": "en-IN", "ID": "id-ID", "VN": "vi-VN",
	"TH": "th-TH", "PH": "en-PH", "MY": "ms-MY", "AE": "ar-AE",
	"SA": "ar-SA", "TR": "tr-TR", "PL": "pl-PL", "SE": "sv-SE",
}

// Detector caches results per proxy for five minutes.
type Detector struct {
	URL               string
	AllowPrivateProxy bool
	mu                sync.Mutex
	cache             map[string]cacheEntry
}

type cacheEntry struct {
	at     time.Time
	result Result
}

// NewDetector creates a detector for the geo endpoint URL.
func NewDetector(endpoint string) (*Detector, error) {
	return &Detector{URL: endpoint, cache: map[string]cacheEntry{}}, nil
}

// Detect returns geo for the direct egress or a proxy exit.
func (d *Detector) Detect(ctx context.Context, proxyURI string, force bool) (Result, error) {
	d.mu.Lock()
	if entry, ok := d.cache[proxyURI]; ok && !force && time.Since(entry.at) < 5*time.Minute {
		d.mu.Unlock()
		return entry.result, nil
	}
	d.mu.Unlock()

	headers, err := d.head(ctx, proxyURI)
	if err != nil {
		return Result{}, err
	}
	result := d.parse(headers, proxyURI != "")
	now := time.Now()
	d.mu.Lock()
	if len(d.cache) >= 256 {
		for k, entry := range d.cache {
			if now.Sub(entry.at) >= 5*time.Minute {
				delete(d.cache, k)
			}
		}
		for k := range d.cache {
			if len(d.cache) < 256 {
				break
			}
			delete(d.cache, k)
		}
	}
	d.cache[proxyURI] = cacheEntry{at: now, result: result}
	d.mu.Unlock()
	return result, nil
}

func (d *Detector) parse(headers http.Header, viaProxy bool) Result {
	parts := strings.Split(headers.Get("x-client-geo"), ",")
	get := func(i int) string {
		if i < len(parts) {
			return parts[i]
		}
		return ""
	}
	lon, _ := strconv.ParseFloat(get(4), 64)
	lat, _ := strconv.ParseFloat(get(5), 64)
	result := Result{
		IP:        headers.Get("x-client-ip"),
		ASN:       headers.Get("x-client-asn"),
		Continent: get(0),
		Country:   get(1),
		Region:    get(2),
		City:      get(3),
		Latitude:  lat,
		Longitude: lon,
		ViaProxy:  viaProxy,
	}
	if lat != 0 || lon != 0 {
		result.Timezone = latlong.LookupZoneName(lat, lon)
	}
	result.Language = languageByCountry[result.Country]
	if result.Language == "" {
		result.Language = "en-US"
	}
	return result
}

func (d *Detector) head(ctx context.Context, proxyURI string) (http.Header, error) {
	if proxyURI == "" {
		req, err := http.NewRequestWithContext(ctx, http.MethodHead, d.URL, nil)
		if err != nil {
			return nil, err
		}
		resp, err := (&http.Client{Timeout: 8 * time.Second}).Do(req)
		if err != nil {
			return nil, fmt.Errorf("geo detect: %w", err)
		}
		defer resp.Body.Close()
		return resp.Header, nil
	}
	return headThroughProxy(ctx, proxyURI, d.URL, d.AllowPrivateProxy)
}

// headThroughProxy issues HEAD through an http or socks5 proxy with
// optional username/password authentication.
func headThroughProxy(ctx context.Context, proxyURI, targetURI string, allowPrivate bool) (http.Header, error) {
	proxy, err := ValidateProxyURI(ctx, proxyURI, allowPrivate)
	if err != nil {
		return nil, err
	}
	target, err := url.Parse(targetURI)
	if err != nil {
		return nil, err
	}
	targetPort := target.Port()
	if targetPort == "" {
		if target.Scheme == "http" {
			targetPort = "80"
		} else {
			targetPort = "443"
		}
	}
	proxyPort := proxy.Port()
	if proxyPort == "" {
		if strings.HasPrefix(proxy.Scheme, "socks5") {
			proxyPort = "1080"
		} else {
			proxyPort = "8080"
		}
	}
	dialer := &net.Dialer{Timeout: 10 * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(proxy.Hostname(), proxyPort))
	if err != nil {
		return nil, fmt.Errorf("dial proxy: %w", err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(15 * time.Second))

	if strings.HasPrefix(proxy.Scheme, "socks5") {
		if err := socks5Connect(conn, proxy, target.Hostname(), targetPort); err != nil {
			return nil, err
		}
	} else {
		if err := httpConnect(conn, proxy, target.Hostname(), targetPort); err != nil {
			return nil, err
		}
	}

	var stream net.Conn = conn
	if target.Scheme == "https" {
		tlsConn := tls.Client(conn, &tls.Config{ServerName: target.Hostname()})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			return nil, fmt.Errorf("tls handshake: %w", err)
		}
		stream = tlsConn
	}
	path := target.Path
	if path == "" {
		path = "/"
	}
	fmt.Fprintf(stream, "HEAD %s HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n", path, target.Hostname())
	resp, err := http.ReadResponse(bufReader(stream), &http.Request{Method: http.MethodHead})
	if err != nil {
		return nil, fmt.Errorf("read geo response: %w", err)
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, resp.Body)
	return resp.Header, nil
}

func httpConnect(conn net.Conn, proxy *url.URL, host, port string) error {
	auth := ""
	if proxy.User != nil {
		password, _ := proxy.User.Password()
		cred := base64.StdEncoding.EncodeToString(
			[]byte(proxy.User.Username() + ":" + password))
		auth = "\r\nProxy-Authorization: Basic " + cred
	}
	fmt.Fprintf(conn, "CONNECT %s:%s HTTP/1.1\r\nHost: %s:%s%s\r\n\r\n",
		host, port, host, port, auth)
	resp, err := http.ReadResponse(bufReader(conn), nil)
	if err != nil {
		return fmt.Errorf("proxy CONNECT: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("proxy CONNECT: status %d", resp.StatusCode)
	}
	return nil
}

func socks5Connect(conn net.Conn, proxy *url.URL, host, port string) error {
	if _, err := conn.Write([]byte{0x05, 0x02, 0x00, 0x02}); err != nil {
		return err
	}
	buf := make([]byte, 2)
	if _, err := io.ReadFull(conn, buf); err != nil {
		return err
	}
	if buf[1] == 0x02 {
		username, password := "", ""
		if proxy.User != nil {
			username = proxy.User.Username()
			password, _ = proxy.User.Password()
		}
		if len(username) > 255 || len(password) > 255 {
			return fmt.Errorf("socks5 credentials exceed 255 bytes")
		}
		packet := []byte{0x01, byte(len(username))}
		packet = append(packet, username...)
		packet = append(packet, byte(len(password)))
		packet = append(packet, password...)
		if _, err := conn.Write(packet); err != nil {
			return err
		}
		if _, err := io.ReadFull(conn, buf); err != nil {
			return err
		}
		if buf[1] != 0x00 {
			return fmt.Errorf("socks5 auth failed")
		}
	} else if buf[1] != 0x00 {
		return fmt.Errorf("socks5 auth method rejected")
	}
	if len(host) > 255 {
		return fmt.Errorf("socks5 host exceeds 255 bytes")
	}
	portNum, _ := strconv.Atoi(port)
	packet := []byte{0x05, 0x01, 0x00, 0x03, byte(len(host))}
	packet = append(packet, host...)
	packet = append(packet, byte(portNum>>8), byte(portNum))
	if _, err := conn.Write(packet); err != nil {
		return err
	}
	header := make([]byte, 4)
	if _, err := io.ReadFull(conn, header); err != nil {
		return err
	}
	if header[1] != 0x00 {
		return fmt.Errorf("socks5 connect failed: %d", header[1])
	}
	var addrLen int
	switch header[3] {
	case 0x01:
		addrLen = 4
	case 0x04:
		addrLen = 16
	case 0x03:
		lenBuf := make([]byte, 1)
		if _, err := io.ReadFull(conn, lenBuf); err != nil {
			return err
		}
		addrLen = int(lenBuf[0])
	default:
		return fmt.Errorf("socks5 unknown address type: %d", header[3])
	}
	tail := make([]byte, addrLen+2)
	if _, err := io.ReadFull(conn, tail); err != nil {
		return err
	}
	return nil
}
