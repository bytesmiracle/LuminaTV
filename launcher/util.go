package main

// 平台无关的通用工具（两平台完全一致的网络逻辑）。

import (
	"hash/fnv"
	"net"
	"net/http"
	"time"
)

func newDirectClient() *http.Client {
	tr := &http.Transport{Proxy: nil, DisableKeepAlives: true}
	return &http.Client{Timeout: 3 * time.Second, Transport: tr}
}

func listenTCP(addr string) (net.Listener, error) { return net.Listen("tcp", addr) }
func tcpPort(ln net.Listener) int                 { return ln.Addr().(*net.TCPAddr).Port }

func fnv32a(s string) uint32 {
	h := fnv.New32a()
	_, _ = h.Write([]byte(s))
	return h.Sum32()
}
