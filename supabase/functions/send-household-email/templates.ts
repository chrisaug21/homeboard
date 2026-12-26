// HTML + plain-text welcome emails for send-household-email.
//
// Email clients ignore CSS variables and external stylesheets, so colors are
// inlined here as hex. They mirror the light-theme brand tokens in
// css/tokens.css — keep them in sync if the palette changes. Flat fills only,
// no gradients, per the design system. Fonts fall back to system stacks
// because email clients don't load web fonts reliably.

const C = {
  aubergine: "#3d1f3a",
  marigold: "#f2b22e",
  sage: "#d3dec7",
  leaf: "#245c43",
  linen: "#f6f5f0",
  card: "#ffffff",
  ink: "#2a1a28",
  muted: "#6b6070",
  border: "#e6e2e4",
};

const DISPLAY_FONT = "'Rubik', 'Helvetica Neue', Helvetica, Arial, sans-serif";
const BODY_FONT = "'Manrope', 'Helvetica Neue', Helvetica, Arial, sans-serif";

export interface TemplateInput {
  displayName: string;
  householdName: string;
  adminUrl: string;
  privacyUrl: string;
  housemateNames: string[];
  // One-time sign-in link to /join for invitees who haven't set a password.
  setPasswordUrl?: string;
}

export interface BuiltEmail {
  subject: string;
  html: string;
  text: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// "Chris", "Chris and Bailey", "Chris, Bailey, and Sam"
function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

function logoUrl(adminUrl: string): string {
  return adminUrl.replace(/\/admin$/, "") + "/brand/email-logo-on-dark.png";
}

interface Step {
  title: string;
  body: string;
}

function stepsHtml(steps: Step[]): string {
  return steps.map((step, index) => `
              <tr>
                <td valign="top" width="40" style="padding:0 0 18px 0;">
                  <div style="width:28px;height:28px;line-height:28px;border-radius:8px;background:${C.sage};color:${C.leaf};font-family:${DISPLAY_FONT};font-weight:700;font-size:14px;text-align:center;">${index + 1}</div>
                </td>
                <td valign="top" style="padding:2px 0 18px 0;font-family:${BODY_FONT};">
                  <div style="font-size:15px;font-weight:700;color:${C.ink};line-height:1.4;">${escapeHtml(step.title)}</div>
                  <div style="font-size:14px;color:${C.muted};line-height:1.5;margin-top:2px;">${escapeHtml(step.body)}</div>
                </td>
              </tr>`).join("");
}

function layout(opts: {
  preheader: string;
  eyebrow: string;
  heading: string;
  introHtml: string;
  steps: Step[];
  stepsHeading: string;
  ctaLabel: string;
  ctaUrl?: string;
  noteHtml?: string;
  input: TemplateInput;
}): string {
  const { input } = opts;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(opts.heading)}</title>
</head>
<body style="margin:0;padding:0;background:${C.linen};">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(opts.preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.linen};">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
          <tr>
            <td style="background:${C.aubergine};border-radius:16px 16px 0 0;padding:28px 32px;">
              <img src="${escapeHtml(logoUrl(input.adminUrl))}" width="185" height="24" alt="Homeboard" style="display:block;border:0;height:24px;width:185px;color:${C.marigold};font-family:${DISPLAY_FONT};font-size:22px;font-weight:700;">
            </td>
          </tr>
          <tr>
            <td style="background:${C.card};padding:36px 32px 12px 32px;border-left:1px solid ${C.border};border-right:1px solid ${C.border};">
              <div style="display:inline-block;background:${C.aubergine};color:${C.marigold};font-family:${DISPLAY_FONT};font-size:11px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;padding:6px 10px;border-radius:6px;">${escapeHtml(opts.eyebrow)}</div>
              <h1 style="margin:18px 0 12px 0;font-family:${DISPLAY_FONT};font-size:28px;line-height:1.2;font-weight:700;color:${C.ink};">${escapeHtml(opts.heading)}</h1>
              <div style="font-family:${BODY_FONT};font-size:16px;line-height:1.6;color:${C.ink};">${opts.introHtml}</div>
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 8px 0;">
                <tr>
                  <td style="background:${C.aubergine};border-radius:10px;">
                    <a href="${escapeHtml(opts.ctaUrl || input.adminUrl)}" style="display:inline-block;padding:14px 26px;font-family:${DISPLAY_FONT};font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px;">${escapeHtml(opts.ctaLabel)} &rarr;</a>
                  </td>
                </tr>
              </table>${opts.noteHtml ? `
              <div style="font-family:${BODY_FONT};font-size:13px;line-height:1.5;color:${C.muted};margin-top:12px;">${opts.noteHtml}</div>` : ""}
            </td>
          </tr>
          <tr>
            <td style="background:${C.card};padding:20px 32px 16px 32px;border-left:1px solid ${C.border};border-right:1px solid ${C.border};">
              <div style="border-top:1px solid ${C.border};padding-top:24px;font-family:${DISPLAY_FONT};font-size:13px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${C.muted};margin-bottom:16px;">${escapeHtml(opts.stepsHeading)}</div>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${stepsHtml(opts.steps)}
              </table>
            </td>
          </tr>
          <tr>
            <td style="background:${C.card};border-radius:0 0 16px 16px;border:1px solid ${C.border};border-top:0;height:16px;line-height:16px;font-size:0;">&nbsp;</td>
          </tr>
          <tr>
            <td align="center" style="padding:24px 16px 0 16px;font-family:${BODY_FONT};font-size:12px;line-height:1.6;color:${C.muted};">
              You're getting this because your email was added to a Homeboard household.<br>
              <a href="${escapeHtml(input.privacyUrl)}" style="color:${C.muted};text-decoration:underline;">Privacy policy</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function greeting(displayName: string): string {
  return displayName ? `Hi ${displayName},` : "Hi there,";
}

export function buildHouseholdCreatedEmail(input: TemplateInput): BuiltEmail {
  const household = input.householdName;
  const steps: Step[] = [
    { title: "Add your people", body: "In Settings > Household, give each person a name and color so to-dos are easy to tell apart." },
    { title: "Pair your wall display", body: "Open homeboard.chrisaug.com/display on your tablet and enter a pairing code from Settings > Display." },
    { title: "Connect your calendar", body: "Link Google Calendar in Settings > Integrations to see the week at a glance." },
  ];

  const introHtml = `
    <p style="margin:0 0 14px 0;">${escapeHtml(greeting(input.displayName))}</p>
    <p style="margin:0;"><strong>${escapeHtml(household)}</strong> is ready. Homeboard keeps your calendar, to-dos, meals, and countdowns on one screen your whole household can see.</p>`;

  const text = [
    greeting(input.displayName),
    "",
    `${household} is ready. Homeboard keeps your calendar, to-dos, meals, and countdowns on one screen your whole household can see.`,
    "",
    `Open Homeboard: ${input.adminUrl}`,
    "",
    "Three quick steps to get set up:",
    ...steps.map((step, i) => `${i + 1}. ${step.title}: ${step.body}`),
    "",
    `Privacy policy: ${input.privacyUrl}`,
  ].join("\n");

  return {
    subject: `Welcome to Homeboard: ${household} is ready`,
    html: layout({
      preheader: `${household} is set up. Here's how to get your display going.`,
      eyebrow: "Welcome home",
      heading: "Your household is ready",
      introHtml,
      steps,
      stepsHeading: "Three quick steps",
      ctaLabel: "Open Homeboard",
      input,
    }),
    text,
  };
}

export function buildMemberAddedEmail(input: TemplateInput): BuiltEmail {
  const household = input.householdName;
  const others = joinNames(input.housemateNames);
  const shareLine = others ? ` You'll share it with ${others}.` : "";
  const shareLineHtml = others ? ` You'll share it with <strong>${escapeHtml(others)}</strong>.` : "";

  const steps: Step[] = [
    { title: "Check the to-do list", body: "See what's on deck and tick things off from your phone." },
    { title: "Plan the week's meals", body: "Add dinners so everyone knows what's cooking." },
    { title: "Count down to something good", body: "Trips, birthdays, date nights. They'll show up on the wall display." },
  ];

  const needsPassword = Boolean(input.setPasswordUrl);
  const nextStep = needsPassword
    ? "Choose a password to get started."
    : "Sign in with this email address to start using it.";
  const expiryNote = "This link works once and expires soon. If it stops working, ask someone in your household to resend your invite from Settings.";

  const introHtml = `
    <p style="margin:0 0 14px 0;">${escapeHtml(greeting(input.displayName))}</p>
    <p style="margin:0;">You've been added to <strong>${escapeHtml(household)}</strong> on Homeboard.${shareLineHtml} ${escapeHtml(nextStep)}</p>`;

  const text = [
    greeting(input.displayName),
    "",
    `You've been added to ${household} on Homeboard.${shareLine} ${nextStep}`,
    "",
    needsPassword ? `Set your password: ${input.setPasswordUrl}` : `Open Homeboard: ${input.adminUrl}`,
    ...(needsPassword ? ["", expiryNote] : []),
    "",
    "A few things to try:",
    ...steps.map((step, i) => `${i + 1}. ${step.title}: ${step.body}`),
    "",
    `Privacy policy: ${input.privacyUrl}`,
  ].join("\n");

  return {
    subject: `You've been added to ${household} on Homeboard`,
    html: layout({
      preheader: `You're now part of ${household}.`,
      eyebrow: "You're in",
      heading: `Welcome to ${household}`,
      introHtml,
      steps,
      stepsHeading: "A few things to try",
      ctaLabel: needsPassword ? "Set your password" : "Open Homeboard",
      ctaUrl: needsPassword ? input.setPasswordUrl : undefined,
      noteHtml: needsPassword ? escapeHtml(expiryNote) : undefined,
      input,
    }),
    text,
  };
}
