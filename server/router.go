package main

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

type Route struct {
	Method   string
	Pattern  string
	Handler  http.Handler
	Segments []string
}

type Router struct {
	mux    *http.ServeMux
	routes []Route
}

type PathParamsKey struct{}
type HandlerFunc any

func NewRouter(mddlwr *Middleware, api *api) *Router {
	mux := http.NewServeMux()
	router := &Router{mux: mux}

	router.Handle("GET", "/api/stones", mddlwr.RequireAuth(api.GetStones))
	router.Handle("GET", "/api/monsters", mddlwr.RequireAuth(api.GetMonsters))
	router.Handle("GET", "/api/swapomat", mddlwr.RequireAuth(api.GetSwapomat))
	router.Handle("GET", "/api/monsters/:id", mddlwr.RequireAuth(api.GetMonster))
	router.Handle("GET", "/api/sprites/:id", mddlwr.RequireAuth(api.StartSprites))
	router.Handle("GET", "/api/counter", mddlwr.RequireAuth(api.GetCounter))
	router.Handle("GET", "/api/products", mddlwr.RequireAuth(api.GetProducts))
	router.Handle("POST", "/api/users/sync", mddlwr.RequireAuth(api.SyncUser))
	router.Handle("POST", "/api/analyze", mddlwr.RequireAuth(api.AnalyzeSpecimen))
	router.Handle("POST", "/api/prepare-monster-swap", mddlwr.RequireAuth(api.SwapMonster))
	router.Handle("POST", "/api/create-payment", mddlwr.RequireAuth(api.CreatePayment))
	router.Handle("PUT", "/api/purchases/:id", mddlwr.RequireAuth(api.OpenPurchase))

	router.Handle("GET", "/api/demo-monster", mddlwr.RequireAuth(api.GetDemoMonster))

	router.Handle("GET", "/api/games", mddlwr.RequireAuth(api.GetGames))
	router.Handle("GET", "/api/games/:game/config", mddlwr.RequireAuth(api.GetGameConfig))
	router.Handle("GET", "/api/games/stats", mddlwr.RequireAuth(api.GetGameStats))
	router.Handle("GET", "/api/games/:game/leaderboard", mddlwr.RequireAuth(api.GetLeaderboard))
	router.Handle("POST", "/api/games/:game/sessions", mddlwr.RequireAuth(api.StartGameSession))
	router.Handle("POST", "/api/games/:game/sessions/:id/finish", mddlwr.RequireAuth(api.FinishGameSession))
	router.Handle("GET", "/api/games/:game/history", mddlwr.RequireAuth(api.GetLeaderboardHistory))
	// BORF Maze
	router.Handle("GET", "/api/mazes/me", mddlwr.RequireAuth(api.GetMazeMe))
	router.Handle("GET", "/api/mazes", mddlwr.RequireAuth(api.GetMazes))
	router.Handle("POST", "/api/mazes/scan", mddlwr.RequireAuth(api.ScanMaze))
	router.Handle("POST", "/api/mazes", mddlwr.RequireAuth(api.CreateMaze))
	router.Handle("PUT", "/api/mazes/:id", mddlwr.RequireAuth(api.UpdateMaze))
	router.Handle("POST", "/api/mazes/:id/publish", mddlwr.RequireAuth(api.PublishMaze))
	router.Handle("POST", "/api/mazes/:id/sessions", mddlwr.RequireAuth(api.StartMazeSession))
	router.Handle("POST", "/api/mazes/:id/sessions/:sid/finish", mddlwr.RequireAuth(api.FinishMazeSession))
	router.Handle("GET", "/api/mazes/:id/leaderboard", mddlwr.RequireAuth(api.GetMazeLeaderboard))

	router.Handle("GET", "/api/task/:id", mddlwr.RequireAuth(api.GetTaskStatus))
	router.Handle("GET", "/api/mint/:id", mddlwr.RequireAuth(api.GetMintStatus))
	router.Handle("GET", "/api/swap/:id", mddlwr.RequireAuth(api.GetSwapStatus))

	router.Handle("GET", "/sse/subscribe/:id", api.SubscribeSSE)

	router.Handle("POST", "/api/debug", mddlwr.RequireAuth(api.DebugLog))
	// stripe webhook
	router.Handle("POST", "/api/stripe-webhook", api.StripeWebhook)

	// dashboard

	// viewer: только чтение. admin: всё остальное.
	router.Handle("GET", "/dashboard/me", mddlwr.RequireViewer(api.GetMe))
	router.Handle("GET", "/dashboard/staff", mddlwr.RequireAdmin(api.GetStaff))
	router.Handle("PUT", "/dashboard/staff", mddlwr.RequireAdmin(api.PutStaff))
	router.Handle("DELETE", "/dashboard/staff/:email", mddlwr.RequireAdmin(api.DeleteStaff))
	router.Handle("PUT", "/dashboard/demo-monster", mddlwr.RequireAdmin(api.SetDemoMonster))
	router.Handle("DELETE", "/dashboard/demo-monster", mddlwr.RequireAdmin(api.ClearDemoMonster))

	router.Handle("PUT", "/dashboard/games/:game/config", mddlwr.RequireAdmin(api.SaveGameConfig))
	router.Handle("GET", "/dashboard/prompts", mddlwr.RequireViewer(api.GetAdminPrompts))
	router.Handle("PUT", "/dashboard/prompts/active", mddlwr.RequireAdmin(api.SaveActivePrompt))
	router.Handle("PUT", "/dashboard/prompts/:n", mddlwr.RequireAdmin(api.SavePrompt))
	router.Handle("POST", "/dashboard/prompts/:n/activate", mddlwr.RequireAdmin(api.ActivatePrompt))
	router.Handle("DELETE", "/dashboard/prompts/:n", mddlwr.RequireAdmin(api.ClearPrompt))
	router.Handle("POST", "/dashboard/generate", mddlwr.RequireAdmin(api.GenerateTest))
	router.Handle("GET", "/dashboard/experiments", mddlwr.RequireViewer(api.GetAdminExperiments))

	return router
}

func (r *Router) Handle(method, pattern string, handler HandlerFunc) {
	var h http.Handler

	switch handler := handler.(type) {
	case http.Handler:
		h = handler
	case func(http.ResponseWriter, *http.Request):
		h = http.HandlerFunc(handler)
	default:
		panic(fmt.Sprintf("router: unsupported handler type %T for %s %s", handler, method, pattern))
	}

	segments := strings.Split(strings.Trim(pattern, "/"), "/")

	route := Route{
		Method:   method,
		Pattern:  pattern,
		Handler:  h,
		Segments: segments,
	}

	r.routes = append(r.routes, route)
}

func (r *Router) matchRoute(method, path string) (*Route, map[string]string) {
	pathSegments := strings.Split(strings.Trim(path, "/"), "/")

	for _, route := range r.routes {
		if route.Method != method {
			continue
		}
		if len(route.Segments) != len(pathSegments) {
			continue
		}

		params := make(map[string]string)
		matches := true
		for i, routeSeg := range route.Segments {
			pathSeg := pathSegments[i]

			if after, ok := strings.CutPrefix(routeSeg, ":"); ok {
				paramName := after
				params[paramName] = pathSeg
			} else if routeSeg != pathSeg {
				matches = false
				break
			}
		}

		if matches {
			return &route, params
		}
	}

	return nil, nil
}

func (r *Router) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	start := time.Now()
	rw := &Responder{
		ResponseWriter: w,
		StatusCode:     http.StatusOK,
	}

	route, params := r.matchRoute(req.Method, req.URL.Path)

	if route == nil {
		rw.SendNotFound()
	} else {
		if len(params) > 0 {
			ctx := context.WithValue(req.Context(), PathParamsKey{}, params)
			req = req.WithContext(ctx)
		}

		route.Handler.ServeHTTP(rw, req)
	}

	if req.Method != http.MethodOptions {
		// id := atomic.AddUint64(&requestIdCounter, 1)

		code := strconv.Itoa(rw.StatusCode)
		var level string
		if rw.StatusCode >= 200 && rw.StatusCode < 300 {
			code = "\033[32m" + code + "\033[0m"
			level = "[INFO]: "
		} else {
			code = "\033[31m" + code + "\033[0m"
			level = "\033[31m[ERROR]\033[0m:"
		}
		module := "API"
		logLine := fmt.Sprintf(
			"%s %s %-8s | %s | %s | %-6s | %s | %s",
			start.Format("02-01-2006 15:04:05"),
			level,
			module,
			accessLogDuration(time.Since(start)),
			code,
			req.Method,
			req.URL.Path,
			rw.UserId,
		)
		if req.URL.RawQuery != "" {
			logLine += "\n params: ?" + req.URL.RawQuery
		}

		fmt.Fprintln(os.Stdout, logLine)
	}
}

func Params(req *http.Request) map[string]string {
	if params, ok := req.Context().Value(PathParamsKey{}).(map[string]string); ok {
		return params
	}
	return nil
}

func accessLogDuration(d time.Duration) string {
	switch {
	case d >= time.Second:
		return fmt.Sprintf("%4ds", int(d.Seconds()))
	case d >= time.Millisecond:
		return fmt.Sprintf("%4dms", int(d.Milliseconds()))
	default:
		return fmt.Sprintf("%4dµs", int(d.Microseconds()))
	}
}
