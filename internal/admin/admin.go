// Package admin implements the internal administration commands. They run
// on the server itself (via `sudo voxely-admin …`) and talk directly to the
// database – there is no admin HTTP API that could be attacked remotely.
package admin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/strkev/voxely/internal/auth"
	"github.com/strkev/voxely/internal/server"
	"github.com/strkev/voxely/internal/store"
	"github.com/strkev/voxely/internal/validate"
)

const usage = `Usage: voxely admin <command>

Commands:
  users list                         List all users
  users export <name|id> [file]      DSGVO Art. 15 data export (JSON, default: stdout)
  users delete <name|id> [--yes]     DSGVO Art. 17 deletion of a user and all their data
  users logout <name|id>             Revoke all sessions of a user
  users reset-password <name|id>     One-time link to set a new password (24 hours; also for admins)
  sessions purge                     Delete expired sessions

  admins allow <name|id>             Give a user the admin panel in the app (load, users, delete/export)
  admins deny <name|id>              Withdraw it (takes effect immediately)
  admins list                        Users who can see the admin panel

  invites allow <name|id>            Let a user create invite codes in the app
  invites deny <name|id>             Withdraw it (also revokes their open codes)
  invites list [name|id]             All codes: who created them, who used them
  invites revoke <code>              Revoke an unused code
`

// Run executes one command. origin is the app's public address (for links).
func Run(ctx context.Context, st *store.Store, origin string, args []string, stdout io.Writer) error {
	if len(args) < 2 {
		fmt.Fprint(stdout, usage)
		return errors.New("missing command")
	}
	switch args[0] + " " + args[1] {
	case "users list":
		return listUsers(ctx, st, stdout)
	case "users export":
		if len(args) < 3 {
			return errors.New("usage: users export <name|id> [file]")
		}
		file := ""
		if len(args) > 3 {
			file = args[3]
		}
		return exportUser(ctx, st, args[2], file, stdout)
	case "users delete":
		if len(args) < 3 {
			return errors.New("usage: users delete <name|id> [--yes]")
		}
		yes := len(args) > 3 && args[3] == "--yes"
		return deleteUser(ctx, st, args[2], yes, stdout)
	case "users logout":
		if len(args) < 3 {
			return errors.New("usage: users logout <name|id>")
		}
		u, err := resolve(ctx, st, args[2])
		if err != nil {
			return err
		}
		n, err := st.DeleteUserSessions(ctx, u.ID, nil)
		if err != nil {
			return err
		}
		fmt.Fprintf(stdout, "Revoked %d session(s) of %s. Open connections close within a minute.\n", n, u.Name)
		return nil
	case "users reset-password":
		if len(args) < 3 {
			return errors.New("usage: users reset-password <name|id>")
		}
		u, err := resolve(ctx, st, args[2])
		if err != nil {
			return err
		}
		token, hash := auth.NewSessionToken()
		expires, err := st.CreatePasswordReset(ctx, u.ID, hash)
		if err != nil {
			return err
		}
		fmt.Fprintf(stdout, "Link for %s to set a new password (works once, until %s):\n\n  %s\n\n"+
			"Whoever has it can take over the account. Earlier group chats stay unreadable for %s.\n",
			u.Name, expires.Local().Format(time.DateTime), server.ResetLink(origin, token), u.Name)
		return nil
	case "invites allow", "invites deny":
		if len(args) < 3 {
			return fmt.Errorf("usage: invites %s <name|id>", args[1])
		}
		u, err := resolve(ctx, st, args[2])
		if err != nil {
			return err
		}
		allow := args[1] == "allow"
		if err := st.SetCanInvite(ctx, u.ID, allow); err != nil {
			return err
		}
		if allow {
			fmt.Fprintf(stdout, "%s can now create invite codes (Settings → Account → Invite friends).\n", u.Name)
		} else {
			fmt.Fprintf(stdout, "%s can no longer create invite codes; their open codes were revoked.\n", u.Name)
		}
		return nil
	case "admins allow", "admins deny":
		if len(args) < 3 {
			return fmt.Errorf("usage: admins %s <name|id>", args[1])
		}
		u, err := resolve(ctx, st, args[2])
		if err != nil {
			return err
		}
		allow := args[1] == "allow"
		if err := st.SetAdmin(ctx, u.ID, allow); err != nil {
			return err
		}
		if allow {
			fmt.Fprintf(stdout, "%s can now open the admin panel (account menu → Admin, or /admin).\n", u.Name)
		} else {
			fmt.Fprintf(stdout, "%s can no longer open the admin panel.\n", u.Name)
		}
		return nil
	case "admins list":
		names, err := st.AdminNames(ctx)
		if err != nil {
			return err
		}
		if len(names) == 0 {
			fmt.Fprintln(stdout, "No admins. Grant with: voxely-admin admins allow <name>")
			return nil
		}
		for _, n := range names {
			fmt.Fprintln(stdout, n)
		}
		return nil
	case "invites list":
		by := ""
		if len(args) > 2 {
			u, err := resolve(ctx, st, args[2])
			if err != nil {
				return err
			}
			by = u.ID
		}
		return listInvites(ctx, st, by, stdout)
	case "invites revoke":
		if len(args) < 3 {
			return errors.New("usage: invites revoke <code>")
		}
		code, ok := validate.InviteCode(args[2])
		if !ok {
			return fmt.Errorf("%q is not a user invite code", args[2])
		}
		if err := st.RevokeInvite(ctx, code, ""); errors.Is(err, store.ErrNotFound) {
			return fmt.Errorf("code %s not found or already used/revoked", code)
		} else if err != nil {
			return err
		}
		fmt.Fprintf(stdout, "Revoked %s.\n", code)
		return nil
	case "sessions purge":
		n, err := st.PurgeExpiredSessions(ctx)
		if err != nil {
			return err
		}
		fmt.Fprintf(stdout, "Purged %d expired session(s).\n", n)
		return nil
	default:
		fmt.Fprint(stdout, usage)
		return fmt.Errorf("unknown command %q", strings.Join(args, " "))
	}
}

func resolve(ctx context.Context, st *store.Store, ref string) (store.User, error) {
	if validate.UUID(ref) {
		u, err := st.UserByID(ctx, ref)
		if err == nil {
			return u, nil
		}
	}
	u, err := st.UserByName(ctx, ref)
	if errors.Is(err, store.ErrNotFound) {
		return u, fmt.Errorf("user %q not found", ref)
	}
	return u, err
}

func listUsers(ctx context.Context, st *store.Store, out io.Writer) error {
	users, err := st.ListUsers(ctx)
	if err != nil {
		return err
	}
	tw := tabwriter.NewWriter(out, 0, 2, 2, ' ', 0)
	fmt.Fprintln(tw, "ID\tNAME\tCREATED\tACTIVE SESSIONS\tCAN INVITE\tINVITED BY")
	for _, u := range users {
		can := "-"
		if u.CanInvite {
			can = "yes"
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%d\t%s\t%s\n", u.ID, u.Name, u.CreatedAt.Format(time.DateTime), u.Sessions, can, deref(u.InvitedBy, "-"))
	}
	fmt.Fprintf(tw, "\n%d user(s)\n", len(users))
	return tw.Flush()
}

func exportUser(ctx context.Context, st *store.Store, ref, file string, out io.Writer) error {
	u, err := resolve(ctx, st, ref)
	if err != nil {
		return err
	}
	ex, err := st.ExportUser(ctx, u.ID)
	if err != nil {
		return err
	}
	w := out
	if file != "" {
		f, err := os.OpenFile(file, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o600)
		if err != nil {
			return err
		}
		defer f.Close()
		w = f
	}
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	if err := enc.Encode(ex); err != nil {
		return err
	}
	if file != "" {
		fmt.Fprintf(out, "Export for %s written to %s (mode 0600).\n", u.Name, file)
	}
	return nil
}

func deleteUser(ctx context.Context, st *store.Store, ref string, yes bool, out io.Writer) error {
	u, err := resolve(ctx, st, ref)
	if err != nil {
		return err
	}
	if !yes {
		fmt.Fprintf(out, "Permanently delete user %s (%s) and all associated data? Type the user name to confirm: ", u.Name, u.ID)
		var answer string
		if _, err := fmt.Fscanln(os.Stdin, &answer); err != nil || answer != u.Name {
			return errors.New("aborted")
		}
	}
	if err := st.DeleteUser(ctx, u.ID); err != nil {
		return err
	}
	fmt.Fprintf(out, "Deleted user %s and all associated data (sessions, friendships, requests, room access).\n", u.Name)
	return nil
}

func deref(p *string, def string) string {
	if p == nil {
		return def
	}
	return *p
}

func listInvites(ctx context.Context, st *store.Store, by string, out io.Writer) error {
	invites, err := st.Invites(ctx, by)
	if err != nil {
		return err
	}
	tw := tabwriter.NewWriter(out, 0, 2, 2, ' ', 0)
	fmt.Fprintln(tw, "CODE\tCREATED BY\tCREATED\tEXPIRES\tSTATUS")
	now := time.Now()
	for _, inv := range invites {
		status := "open"
		switch {
		case inv.UsedAt != nil:
			status = "used by " + deref(inv.UsedBy, "(deleted user)") + " on " + inv.UsedAt.Format(time.DateTime)
		case inv.RevokedAt != nil:
			status = "revoked"
		case now.After(inv.ExpiresAt):
			status = "expired"
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\n", inv.Code, deref(inv.Inviter, "(deleted user)"),
			inv.CreatedAt.Format(time.DateTime), inv.ExpiresAt.Format(time.DateTime), status)
	}
	fmt.Fprintf(tw, "\n%d code(s)\n", len(invites))
	return tw.Flush()
}
