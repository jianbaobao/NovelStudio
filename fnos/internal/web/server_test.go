package web

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jianbaobao/novelstudio-fnos/internal/data"
)

func newTestServer(t *testing.T) (*Server, http.Handler) {
	t.Helper()
	rt, err := data.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(rt.Close)
	s := New(rt)
	return s, s.Handler("")
}

func TestHealth(t *testing.T) {
	_, h := newTestServer(t)
	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("code = %d", rec.Code)
	}
	var m map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatal(err)
	}
	if m["ok"] != true {
		t.Fatalf("body = %s", rec.Body.String())
	}
}

func TestStateEmpty(t *testing.T) {
	_, h := newTestServer(t)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/state", nil))
	var m struct {
		OK       bool   `json:"ok"`
		Platform string `json:"platform"`
		Projects []any  `json:"projects"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatal(err)
	}
	if !m.OK || m.Platform != "fanqie" {
		t.Fatalf("unexpected: %s", rec.Body.String())
	}
	if len(m.Projects) != 0 {
		t.Fatalf("expected no projects, got %d", len(m.Projects))
	}
}

func TestCreateProject(t *testing.T) {
	_, h := newTestServer(t)
	body := strings.NewReader(`{"name":"测试书","direction":"都市悬疑"}`)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/projects", body))
	if rec.Code != 200 {
		t.Fatalf("code = %d body = %s", rec.Code, rec.Body.String())
	}
	var r struct {
		Project struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"project"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &r); err != nil {
		t.Fatal(err)
	}
	if r.Project.ID == "" || r.Project.Name != "测试书" {
		t.Fatalf("bad project: %s", rec.Body.String())
	}

	// 状态里应能看到这本书
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, "/api/state", nil))
	var st struct {
		Projects []struct {
			Name string `json:"name"`
		} `json:"projects"`
	}
	_ = json.Unmarshal(rec2.Body.Bytes(), &st)
	if len(st.Projects) != 1 || st.Projects[0].Name != "测试书" {
		t.Fatalf("state missing project: %s", rec2.Body.String())
	}
}

func TestCreateProjectRejectsEmptyName(t *testing.T) {
	_, h := newTestServer(t)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/projects", strings.NewReader(`{"name":"  "}`)))
	if rec.Code != 400 {
		t.Fatalf("code = %d", rec.Code)
	}
}

func TestSaveChapter(t *testing.T) {
	_, h := newTestServer(t)
	h.ServeHTTP(httptest.NewRecorder(),
		httptest.NewRequest(http.MethodPost, "/api/projects", strings.NewReader(`{"name":"书"}`)))
	// 取出 id
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/state", nil))
	var st struct {
		Projects []struct {
			ID string `json:"id"`
		} `json:"projects"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &st)
	if len(st.Projects) != 1 {
		t.Fatal("no project")
	}
	id := st.Projects[0].ID

	payload := strings.NewReader(`{"projectId":"` + id + `","index":1,"title":"第1章","content":"　　他推开门。\n\n\n　　走了进去。"}`)
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, httptest.NewRequest(http.MethodPost, "/api/chapter", payload))
	if rec2.Code != 200 {
		t.Fatalf("code = %d body = %s", rec2.Code, rec2.Body.String())
	}
	var r struct {
		OK    bool `json:"ok"`
		Words int  `json:"words"`
	}
	_ = json.Unmarshal(rec2.Body.Bytes(), &r)
	if !r.OK {
		t.Fatalf("save failed: %s", rec2.Body.String())
	}
	// 清洗后空行应被合并，字数只算汉字
	if r.Words != 8 {
		t.Fatalf("words = %d, want 8", r.Words)
	}
}

func TestStaticServesIndex(t *testing.T) {
	_, h := newTestServer(t)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != 200 {
		t.Fatalf("code = %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "墨引") {
		t.Fatal("index.html not served")
	}
}

func TestGatewayPrefixRoutes(t *testing.T) {
	rt, err := data.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(rt.Close)
	s := New(rt)
	h := s.Handler("/app/Moyin")

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/app/Moyin/api/health", nil))
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "\"ok\":true") {
		t.Fatalf("prefixed api failed: %d %s", rec.Code, rec.Body.String())
	}

	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, "/app/Moyin/", nil))
	if rec2.Code != 200 || !strings.Contains(rec2.Body.String(), "墨引") {
		t.Fatalf("prefixed index failed: %d", rec2.Code)
	}
}