// Sends a welcome email when someone joins a household.
//
// Called only by the users_household_email database trigger (see migration
// 20261206120000_household_welcome_emails.sql) with { user_id }. The caller
// proves itself with the x-webhook-secret header, which must match the
// HOUSEHOLD_EMAIL_WEBHOOK_SECRET edge function secret.
//
// Which email goes out:
//   * household_created: the user is the only person in their household
//     (the creator, right after create-household-on-signup).
//   * member_added: the household already had other people in it. If the
//     person has never signed in (an invite from invite-household-member),
//     the email carries a one-time set-password link to /join.
//
// { resend: true } (from invite-household-member) skips Resend's idempotency
// dedupe so an admin can re-send an invite whose link expired.
//
// Required secrets: RESEND_API_KEY, HOUSEHOLD_EMAIL_WEBHOOK_SECRET.
// Optional: EMAIL_FROM (default "Homeboard <hello@mail.chrisaug.com>"),
//           APP_URL (default "https://homeboard.chrisaug.com").

import { createClient } from "jsr:@supabase/supabase-js@2";
import { buildHouseholdCreatedEmail, buildMemberAddedEmail } from "./templates.ts";

const DEFAULT_FROM = "Homeboard <hello@mail.chrisaug.com>";
const DEFAULT_APP_URL = "https://homeboard.chrisaug.com";

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

// Constant-time comparison so the secret can't be guessed byte by byte.
function secretsMatch(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

Deno.serve(async (request) => {
  if (request.method !== "POST") {
    return jsonResponse(405, { error: "Method not allowed" });
  }

  const expectedSecret = Deno.env.get("HOUSEHOLD_EMAIL_WEBHOOK_SECRET") ?? "";
  const resendApiKey = Deno.env.get("RESEND_API_KEY") ?? "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

  if (!expectedSecret || !resendApiKey || !supabaseUrl || !serviceRoleKey) {
    console.error("send-household-email: missing environment variables");
    return jsonResponse(500, { error: "not_configured" });
  }

  const providedSecret = request.headers.get("x-webhook-secret") ?? "";
  if (!secretsMatch(providedSecret, expectedSecret)) {
    return jsonResponse(401, { error: "Unauthorized" });
  }

  let userId: unknown;
  let isResend = false;
  try {
    const body = await request.json();
    userId = body?.user_id;
    isResend = body?.resend === true;
  } catch (_error) {
    return jsonResponse(400, { error: "Invalid request body" });
  }
  if (!isUuid(userId)) {
    return jsonResponse(400, { error: "Invalid user_id" });
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: userRow, error: userError } = await supabase
    .from("users")
    .select("id, household_id, display_name, role")
    .eq("id", userId)
    .maybeSingle();

  if (userError || !userRow?.household_id) {
    console.error("send-household-email: user row not found", { userId, userError });
    return jsonResponse(404, { error: "user_not_found" });
  }

  const { data: authData, error: authError } = await supabase.auth.admin.getUserById(userId);
  const email = authData?.user?.email;
  if (authError || !email) {
    console.error("send-household-email: no email for user", { userId, authError });
    return jsonResponse(404, { error: "email_not_found" });
  }

  const [{ data: household }, { data: housemates }] = await Promise.all([
    supabase.from("households").select("name").eq("id", userRow.household_id).maybeSingle(),
    supabase
      .from("users")
      .select("id, display_name")
      .eq("household_id", userRow.household_id)
      .neq("id", userId),
  ]);

  const appUrl = (Deno.env.get("APP_URL") || DEFAULT_APP_URL).replace(/\/+$/, "");
  const otherNames = (housemates ?? [])
    .map((row) => (row.display_name ?? "").trim())
    .filter(Boolean);

  const kind = (housemates ?? []).length === 0 ? "household_created" : "member_added";

  // Invitees have no password yet: give them a one-time link that signs them
  // in on /join, where they choose one. Supabase's recovery link does exactly
  // that, and works whether or not the account already had a password.
  let setPasswordUrl = "";
  // A resend always gets a fresh link: opening an earlier link counts as a
  // sign-in even if the person left before choosing a password.
  if (kind === "member_added" && (!authData.user.last_sign_in_at || isResend)) {
    const { data: linkData, error: linkError } = await supabase.auth.admin.generateLink({
      type: "recovery",
      email,
      options: { redirectTo: `${appUrl}/join` },
    });
    if (linkError || !linkData?.properties?.action_link) {
      console.error("send-household-email: could not create set-password link", { userId, linkError });
      return jsonResponse(500, { error: "link_failed" });
    }
    setPasswordUrl = linkData.properties.action_link;
  }

  const templateInput = {
    displayName: (userRow.display_name ?? "").trim(),
    householdName: (household?.name ?? "").trim() || "your household",
    adminUrl: `${appUrl}/admin`,
    privacyUrl: `${appUrl}/privacy`,
    housemateNames: otherNames,
    setPasswordUrl,
  };
  const message = kind === "household_created"
    ? buildHouseholdCreatedEmail(templateInput)
    : buildMemberAddedEmail(templateInput);

  const resendResponse = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${resendApiKey}`,
      "Content-Type": "application/json",
      // Resend dedupes the same key for 24h, so a repeated trigger call for
      // the same user and email type never sends twice.
      "Idempotency-Key": isResend ? `${kind}-${userId}-${Date.now()}` : `${kind}-${userId}`,
    },
    body: JSON.stringify({
      from: Deno.env.get("EMAIL_FROM") || DEFAULT_FROM,
      to: [email],
      subject: message.subject,
      html: message.html,
      text: message.text,
      tags: [{ name: "type", value: kind }],
    }),
  });

  if (!resendResponse.ok) {
    // Log the status only: the body can echo the recipient address.
    console.error("send-household-email: Resend rejected the email", {
      userId,
      kind,
      status: resendResponse.status,
    });
    return jsonResponse(502, { error: "send_failed" });
  }

  return jsonResponse(200, { sent: kind });
});
