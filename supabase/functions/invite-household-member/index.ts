// Lets a household admin give an existing household member (a row in
// household_members with no login yet) their own Homeboard login.
//
// POST { action: "invite", member_id, email }
//   Creates the login if the email has none, then inserts the users row
//   linking it to the household and member. That insert fires the
//   users_household_email trigger, which sends the "You've been added" email
//   with a set-password link to /join.
// POST { action: "resend", member_id }
//   Re-sends that email, with a fresh set-password link, for a linked member
//   who hasn't chosen a password yet.
//
// Invitees join as role "admin": every other admin-facing edge function
// (calendar, pairing, displays) requires it, so a lesser role would leave them
// with a half-working app. Revisit if real member permissions are added.
//
// Required secrets: HOUSEHOLD_EMAIL_WEBHOOK_SECRET (shared with
// send-household-email, used for "resend").

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, SupabaseClient } from "jsr:@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function normalizeEmail(value: unknown): string {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254 ? email : "";
}

function getServiceRoleClient(): SupabaseClient {
  return createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
}

// Same check as manage-display-devices: verify the session with Supabase Auth,
// then confirm the caller is an admin of a household.
async function requireAdmin(
  req: Request,
  supabase: SupabaseClient,
): Promise<{ userId: string; householdId: string } | null> {
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) return null;
  const jwt = authHeader.slice("Bearer ".length).trim();
  if (!jwt) return null;

  const { data: userData, error: userError } = await supabase.auth.getUser(jwt);
  if (userError || !userData?.user?.id) return null;

  const { data: userRow, error: userRowError } = await supabase
    .from("users")
    .select("household_id, role")
    .eq("id", userData.user.id)
    .maybeSingle();

  if (userRowError || !userRow?.household_id || userRow.role !== "admin") return null;
  return { userId: userData.user.id, householdId: userRow.household_id };
}

async function loadMember(supabase: SupabaseClient, householdId: string, memberId: string) {
  const { data, error } = await supabase
    .from("household_members")
    .select("id, display_name, is_active")
    .eq("id", memberId)
    .eq("household_id", householdId)
    .maybeSingle();
  if (error || !data || data.is_active === false) return null;
  return data;
}

async function handleInvite(
  supabase: SupabaseClient,
  householdId: string,
  memberId: string,
  email: string,
): Promise<Response> {
  const member = await loadMember(supabase, householdId, memberId);
  if (!member) return jsonResponse(404, { error: "member_not_found" });

  // Refuse before creating anything if the welcome email can't be sent, so
  // the admin is never told an invite went out when it didn't.
  const { data: emailReady } = await supabase.rpc("household_email_configured");
  if (emailReady !== true || !Deno.env.get("RESEND_API_KEY")) {
    console.error("invite-household-member: email delivery is not configured");
    return jsonResponse(503, { error: "email_not_configured" });
  }

  const { data: existingLink } = await supabase
    .from("users")
    .select("id")
    .eq("member_id", memberId)
    .maybeSingle();
  if (existingLink) return jsonResponse(409, { error: "member_has_login" });

  const { data: existingAuthId, error: lookupError } = await supabase.rpc(
    "find_auth_user_id_by_email",
    { p_email: email },
  );
  if (lookupError) {
    console.error("invite-household-member: email lookup failed", { householdId, lookupError });
    return jsonResponse(500, { error: "invite_failed" });
  }

  let authUserId = typeof existingAuthId === "string" ? existingAuthId : "";
  let createdAuthUser = false;
  // Whether they still need to choose a password. This can't be read from the
  // stored password: Supabase Auth saves a random one for users created
  // without one. The auth_users_clear_invite_pending trigger clears it.
  let invitePending = true;

  if (authUserId) {
    const { data: existingUserRow } = await supabase
      .from("users")
      .select("household_id")
      .eq("id", authUserId)
      .maybeSingle();
    if (existingUserRow?.household_id) {
      // Same answer as any other unusable address, so an admin can't use
      // invites to learn which emails belong to some household.
      return jsonResponse(409, { error: "email_unavailable" });
    }
    // A login that has been used already has a password its owner knows.
    const { data: existingAuth, error: existingAuthError } = await supabase.auth.admin
      .getUserById(authUserId);
    if (existingAuthError || !existingAuth?.user) {
      console.error("invite-household-member: login lookup failed", { householdId, existingAuthError });
      return jsonResponse(500, { error: "invite_failed" });
    }
    invitePending = !existingAuth.user.last_sign_in_at;
  } else {
    // The invitee chooses a password from the email's /join link.
    const { data: created, error: createError } = await supabase.auth.admin.createUser({
      email,
      email_confirm: true,
    });
    if (createError || !created?.user?.id) {
      console.error("invite-household-member: createUser failed", { householdId, createError });
      return jsonResponse(500, { error: "invite_failed" });
    }
    authUserId = created.user.id;
    createdAuthUser = true;
  }

  // Re-check right before linking: the member may have been removed while
  // the login was being created.
  const stillActive = await loadMember(supabase, householdId, memberId);
  const { error: insertError } = !stillActive
    ? { error: { message: "member no longer active" } }
    : await supabase.from("users").insert({
      id: authUserId,
      household_id: householdId,
      display_name: member.display_name,
      role: "admin",
      member_id: memberId,
      invite_pending: invitePending,
      preferences: { onboarding_complete: true },
    });

  if (insertError) {
    console.error("invite-household-member: users insert failed", { householdId, memberId, insertError });
    if (createdAuthUser) {
      const { error: deleteError } = await supabase.auth.admin.deleteUser(authUserId);
      if (deleteError) {
        console.error("invite-household-member: rollback deleteUser failed", { authUserId, deleteError });
      }
    }
    return jsonResponse(500, { error: "invite_failed" });
  }

  return jsonResponse(200, { invited: true });
}

async function handleResend(
  supabase: SupabaseClient,
  householdId: string,
  memberId: string,
): Promise<Response> {
  const member = await loadMember(supabase, householdId, memberId);
  if (!member) return jsonResponse(404, { error: "member_not_found" });

  const { data: link } = await supabase
    .from("users")
    .select("id")
    .eq("member_id", memberId)
    .eq("household_id", householdId)
    .maybeSingle();
  if (!link?.id) return jsonResponse(404, { error: "not_invited" });

  // Only while the invite is pending: never send a set-password link to
  // someone who already chose a password.
  const { data: hasPassword, error: passwordError } = await supabase.rpc("auth_user_has_password", {
    p_user_id: link.id,
  });
  if (passwordError) {
    console.error("invite-household-member: password check failed", { householdId, passwordError });
    return jsonResponse(500, { error: "resend_failed" });
  }
  if (hasPassword === true) return jsonResponse(409, { error: "already_joined" });

  const secret = Deno.env.get("HOUSEHOLD_EMAIL_WEBHOOK_SECRET") ?? "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  if (!secret || !supabaseUrl) {
    console.error("invite-household-member: missing email configuration");
    return jsonResponse(500, { error: "resend_failed" });
  }

  const response = await fetch(`${supabaseUrl}/functions/v1/send-household-email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-webhook-secret": secret },
    body: JSON.stringify({ user_id: link.id, resend: true }),
  });

  if (!response.ok) {
    console.error("invite-household-member: resend failed", { householdId, status: response.status });
    return jsonResponse(502, { error: "resend_failed" });
  }
  return jsonResponse(200, { resent: true });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse(405, { error: "Method not allowed" });

  const supabase = getServiceRoleClient();
  const caller = await requireAdmin(req, supabase);
  if (!caller) return jsonResponse(401, { error: "Unauthorized" });

  let body: { action?: unknown; member_id?: unknown; email?: unknown };
  try {
    body = await req.json();
  } catch (_error) {
    return jsonResponse(400, { error: "Invalid request body" });
  }

  if (!isUuid(body.member_id)) return jsonResponse(400, { error: "invalid_member" });

  if (body.action === "invite") {
    const email = normalizeEmail(body.email);
    if (!email) return jsonResponse(400, { error: "invalid_email" });
    return handleInvite(supabase, caller.householdId, body.member_id, email);
  }
  if (body.action === "resend") {
    return handleResend(supabase, caller.householdId, body.member_id);
  }
  return jsonResponse(400, { error: "unknown_action" });
});
