package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type githubRelease struct {
	TagName string `json:"tag_name"`
	HTMLURL string `json:"html_url"`
	Name    string `json:"name"`
}

func readAppVersion(appDir string) string {
	// 优先读取打包期写入的 LuminaTV 发行版本号，避免与上游 package.json 基础版本混淆
	for _, name := range []string{"lumina-version.txt", "LUMINA_VERSION"} {
		if b, err := os.ReadFile(filepath.Join(appDir, name)); err == nil {
			s := strings.TrimPrefix(string(b), "\ufeff")
			v := strings.TrimPrefix(strings.TrimSpace(s), "v")
			if v != "" {
				return v
			}
		}
	}
	b, err := os.ReadFile(filepath.Join(appDir, "package.json"))
	if err != nil {
		return "0.0.0"
	}
	var pkg struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(b, &pkg); err != nil || pkg.Version == "" {
		return "0.0.0"
	}
	return strings.TrimPrefix(strings.TrimSpace(pkg.Version), "v")
}

// compareSemver 若 a > b 返回 > 0
func compareSemver(a, b string) int {
	pa := strings.Split(strings.TrimPrefix(strings.TrimSpace(a), "v"), ".")
	pb := strings.Split(strings.TrimPrefix(strings.TrimSpace(b), "v"), ".")
	n := len(pa)
	if len(pb) > n {
		n = len(pb)
	}
	for i := 0; i < n; i++ {
		var va, vb int
		if i < len(pa) {
			va, _ = strconv.Atoi(strings.SplitN(pa[i], "-", 2)[0])
		}
		if i < len(pb) {
			vb, _ = strconv.Atoi(strings.SplitN(pb[i], "-", 2)[0])
		}
		if va != vb {
			return va - vb
		}
	}
	return 0
}

// checkGitHubUpdate 检查 GitHub 最新 Release；interactive=true 时无更新也给提示
func checkGitHubUpdate(repo, currentVer, proxyAddr string, interactive bool) {
	repo = strings.TrimSpace(repo)
	if repo == "" || !strings.Contains(repo, "/") {
		if interactive {
			messageBox("尚未在 LuminaTV.ini 配置 update_repo（例如 bytesmiracle/LuminaTV）。", "检查更新")
		}
		return
	}

	tr := &http.Transport{}
	if proxyAddr != "" {
		if pu, err := url.Parse(proxyAddr); err == nil {
			tr.Proxy = http.ProxyURL(pu)
		}
	}
	client := &http.Client{Transport: tr, Timeout: 8 * time.Second}

	apiURL := fmt.Sprintf("https://api.github.com/repos/%s/releases/latest", repo)
	req, err := http.NewRequest("GET", apiURL, nil)
	if err != nil {
		return
	}
	req.Header.Set("User-Agent", "LuminaTV-Launcher/1.0")
	req.Header.Set("Accept", "application/vnd.github+json")

	resp, err := client.Do(req)
	if err != nil {
		logf("检查更新失败: %v", err)
		if interactive {
			messageBox("检查更新失败，请确认网络或代理状态后重试。", "检查更新")
		}
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound {
		if interactive {
			messageBox(fmt.Sprintf("当前已是最新版本 v%s（仓库暂无新 Release）。", currentVer), "检查更新")
		}
		return
	}
	if resp.StatusCode != http.StatusOK {
		if interactive {
			messageBox(fmt.Sprintf("检查更新失败（HTTP %d）。", resp.StatusCode), "检查更新")
		}
		return
	}

	var rel githubRelease
	if err := json.NewDecoder(resp.Body).Decode(&rel); err != nil || rel.TagName == "" {
		return
	}

	latest := strings.TrimPrefix(strings.TrimSpace(rel.TagName), "v")
	if compareSemver(latest, currentVer) > 0 {
		logf("发现新版本: v%s（当前 v%s）-> %s", latest, currentVer, rel.HTMLURL)
		prompt := fmt.Sprintf("发现光影TV 新版本 v%s（当前 v%s）！\n\n是否立即打开浏览器前往 GitHub 下载更新？", latest, currentVer)
		if confirmYesNo(prompt, "发现新版本") {
			openExternalURL(rel.HTMLURL)
		}
		return
	}

	if interactive {
		messageBox(fmt.Sprintf("当前已是最新版本 v%s。", currentVer), "检查更新")
	}
}
