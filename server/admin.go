package main

import (
	"database/sql"
	"errors"
	"fmt"
	"net/http"
)

// lookupError: «нет строки» — это 404, а не повод слать 500 и сообщение в Telegram.
func (a *api) lookupError(w *Responder, err error, what string) {
	if errors.Is(err, sql.ErrNoRows) {
		w.SendNotFound(what + " not found")
		return
	}
	a.DbError(w, err)
}

// ───────────────────────── кто я ─────────────────────────

// GET /dashboard/me  (viewer+)
func (a *api) GetMe(w *Responder, r *http.Request) {
	claims, _ := Claims(r)
	email, _ := claims.Email()
	w.Send(struct {
		Email string
		Role  Role
	}{NormalizeEmail(email), StaffRole(r)})
}

// ───────────────────────── доступ ─────────────────────────

// GET /dashboard/staff  (admin)
func (a *api) GetStaff(w *Responder, r *http.Request) {
	noCache(w)
	list, err := a.db.SelectStaff(r.Context())
	if err != nil {
		a.DbError(w, err)
		return
	}
	w.Send(struct{ Staff []StaffMember }{list})
}

// PUT /dashboard/staff  {email, role}  (admin). Email может ещё не быть в users.
func (a *api) PutStaff(w *Responder, r *http.Request) {
	claims, _ := Claims(r)
	var form struct {
		Email string `json:"email"`
		Role  Role   `json:"role"`
	}
	if !readJSON(w, r, &form) {
		return
	}
	email := NormalizeEmail(form.Email)
	if !ValidEmail(email) {
		w.SendBadRequest("invalid email")
		return
	}
	if !form.Role.Valid() {
		w.SendBadRequest("role must be admin or viewer")
		return
	}

	by, _ := claims.Email()
	if err := a.db.UpsertStaff(r.Context(), email, form.Role, NormalizeEmail(by)); err != nil {
		if errors.Is(err, ErrLastAdmin) {
			w.sendError(http.StatusConflict, err.Error())
			return
		}
		a.DbError(w, err)
		return
	}
	a.staff.Invalidate()
	LogInfo("Admin", fmt.Sprintf("%s set %s -> %s", NormalizeEmail(by), email, form.Role))

	w.Send(struct {
		Email string
		Role  Role
	}{email, form.Role})
}

// DELETE /dashboard/staff/:email  (admin)
func (a *api) DeleteStaff(w *Responder, r *http.Request) {
	claims, _ := Claims(r)
	email := NormalizeEmail(Params(r)["email"])
	if !ValidEmail(email) {
		w.SendBadRequest("invalid email")
		return
	}

	if err := a.db.DeleteStaff(r.Context(), email); err != nil {
		switch {
		case errors.Is(err, sql.ErrNoRows):
			w.SendNotFound("no such user in staff")
		case errors.Is(err, ErrLastAdmin):
			w.sendError(http.StatusConflict, err.Error())
		default:
			a.DbError(w, err)
		}
		return
	}
	a.staff.Invalidate()

	by, _ := claims.Email()
	LogInfo("Admin", fmt.Sprintf("%s revoked %s", NormalizeEmail(by), email))
	w.SendNoContent()
}

// ───────────────────────── демо-монстр ─────────────────────────

type demoResponse struct {
	Monster *Monster
}

// GET /api/demo-monster — только для сотрудников; остальным всегда null.
func (a *api) GetDemoMonster(w *Responder, r *http.Request) {
	noCache(w)
	ctx := r.Context()
	claims, _ := Claims(r)

	role, err := a.staff.RoleOfClaims(ctx, claims)
	if err != nil {
		a.InternalError(w, err)
		return
	}
	if !role.IsStaff() {
		w.Send(demoResponse{})
		return
	}

	id, found, err := a.db.SelectDemoMonsterId(ctx)
	if err != nil {
		a.DbError(w, err)
		return
	}
	if !found {
		w.Send(demoResponse{})
		return
	}

	m, err := a.db.AccessMonster(ctx, id, claims.Id, true)
	if err != nil {
		a.lookupError(w, err, "monster")
		return
	}
	w.Send(demoResponse{&m})
}

// PUT /dashboard/demo-monster  {monster_id}  (admin)
func (a *api) SetDemoMonster(w *Responder, r *http.Request) {
	ctx := r.Context()
	claims, _ := Claims(r)

	var form struct {
		MonsterId int `json:"monster_id"`
	}
	if !readJSON(w, r, &form) {
		return
	}
	if form.MonsterId <= 0 {
		w.SendBadRequest("monster_id is required")
		return
	}

	if err := a.db.SetDemoMonster(ctx, form.MonsterId); err != nil {
		switch {
		case errors.Is(err, sql.ErrNoRows):
			w.SendNotFound("monster not found")
		case errors.Is(err, ErrMonsterNotReady):
			w.sendError(http.StatusConflict, "monster sprites are not ready")
		default:
			a.DbError(w, err)
		}
		return
	}

	m, err := a.db.AccessMonster(ctx, form.MonsterId, claims.Id, true)
	if err != nil {
		a.lookupError(w, err, "monster")
		return
	}
	by, _ := claims.Email()
	LogInfo("Admin", fmt.Sprintf("%s set demo monster %d", NormalizeEmail(by), form.MonsterId))
	w.Send(demoResponse{&m})
}

// DELETE /dashboard/demo-monster  (admin)
func (a *api) ClearDemoMonster(w *Responder, r *http.Request) {
	if err := a.db.ClearDemoMonster(r.Context()); err != nil {
		a.DbError(w, err)
		return
	}
	w.SendNoContent()
}
