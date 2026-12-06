    // ── Auth state ──────────────────────────────────────────────
    let adminCurrentHouseholdId = DISPLAY_HOUSEHOLD_ID;
    let adminCurrentUser = null;
    let adminUiStarted = false;
    let adminLastSyncedInterval = null;

    function normalizeAdminTheme(theme) {
      return normalizeTheme(theme);
    }

    function applyAdminTheme(theme) {
      if (typeof applyColorScheme === "function") {
        applyColorScheme(normalizeAdminTheme(theme));
      }
    }

    function getAdminHouseholdId() {
      return adminCurrentHouseholdId || DISPLAY_HOUSEHOLD_ID;
    }

    async function checkAdminAuthSession() {
      const client = getSupabaseClient();
      if (!client) return null;
      try {
        const { data: { session } } = await client.auth.getSession();
        return session || null;
      } catch {
        return null;
      }
    }

    async function lookupAdminUserRow(authUserId) {
      const client = getSupabaseClient();
      if (!client) return null;
      try {
        const { data, error } = await client
          .from("users")
          .select("household_id, display_name, preferences, member_id")
          .eq("id", authUserId)
          .single();
        if (error || !data) return null;
        return data;
      } catch {
        return null;
      }
    }

    function buildAdminCurrentUser(authUserId, userRow) {
      const preferences = userRow?.preferences && typeof userRow.preferences === "object"
        ? { ...userRow.preferences }
        : {};
      const adminTheme = normalizeAdminTheme(preferences.admin_theme);

      return {
        id: authUserId,
        displayName: userRow?.display_name || "",
        householdId: userRow?.household_id || DISPLAY_HOUSEHOLD_ID,
        member_id: String(userRow?.member_id || "").trim(),
        preferences: {
          ...preferences,
          admin_theme: adminTheme
        }
      };
    }

    async function doAdminLogin(email, password) {
      const client = getSupabaseClient();
      if (!client) throw new Error("unavailable");
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error) throw error;
      const userRow = await lookupAdminUserRow(data.user.id);
      if (!userRow) {
        try {
          await client.auth.signOut();
        } catch {}
        adminCurrentHouseholdId = DISPLAY_HOUSEHOLD_ID;
        adminCurrentUser = null;
        throw new Error("Account not found in household");
      }
      adminCurrentHouseholdId = userRow.household_id;
      adminCurrentUser = buildAdminCurrentUser(data.user.id, userRow);
      resetAdminMealLibraryCache();
      return adminCurrentUser;
    }

    async function doAdminLogout() {
      const client = getSupabaseClient();
      if (client) {
        try { await client.auth.signOut(); } catch {}
      }
      if (adminLastSyncedInterval) {
        clearInterval(adminLastSyncedInterval);
        adminLastSyncedInterval = null;
      }
      adminUiStarted = false;
      adminCurrentHouseholdId = DISPLAY_HOUSEHOLD_ID;
      adminCurrentUser = null;
      resetAdminMealLibraryCache();
      clearAdminCalCache();
      applyAdminTheme("light");
      setAdminAuthView("login");
      const errorEl = document.getElementById("admin-login-error");
      if (errorEl) { errorEl.hidden = true; errorEl.textContent = ""; }
      setAdminLoginNotice("");
      const emailInput = document.getElementById("admin-login-email");
      const passInput = document.getElementById("admin-login-password");
      if (emailInput) emailInput.value = "";
      if (passInput) passInput.value = "";
    }

    function setAdminLoginNotice(message) {
      const noticeEl = document.getElementById("admin-login-notice");
      if (!noticeEl) return;
      noticeEl.textContent = message;
      noticeEl.hidden = !message;
    }

    // Sends Supabase's password-reset email. The link opens /reset (join.html),
    // where the person chooses a new password. The reply is the same whether
    // or not the email has an account, so this can't be used to probe emails.
    async function handleAdminForgotPassword() {
      const errorEl = document.getElementById("admin-login-error");
      const forgotBtn = document.getElementById("admin-login-forgot");
      const email = document.getElementById("admin-login-email")?.value.trim() || "";
      if (errorEl) { errorEl.hidden = true; errorEl.textContent = ""; }
      setAdminLoginNotice("");

      const showLoginError = (message) => {
        if (!errorEl) return;
        errorEl.textContent = message;
        errorEl.hidden = false;
      };

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        showLoginError("Enter your email above, then tap Forgot password.");
        document.getElementById("admin-login-email")?.focus();
        return;
      }

      const client = getSupabaseClient();
      if (!client) {
        showLoginError("Something went wrong. Please try again.");
        return;
      }

      if (forgotBtn) { forgotBtn.disabled = true; forgotBtn.textContent = "Sending\u2026"; }
      try {
        const { error } = await client.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}/reset`
        });
        if (error && (error.status === 429 || /rate limit/i.test(String(error.message || "")))) {
          showLoginError("Too many reset requests. Please wait a few minutes and try again.");
          return;
        }
        if (error) {
          console.error("Password reset request failed.", error);
          showLoginError("Something went wrong. Please try again.");
          return;
        }
        setAdminLoginNotice("If that email has a Homeboard account, we've sent a link to reset your password. Check your inbox.");
      } catch (err) {
        console.error("Password reset request failed.", err);
        showLoginError("Something went wrong. Please try again.");
      } finally {
        if (forgotBtn) { forgotBtn.disabled = false; forgotBtn.textContent = "Forgot password?"; }
      }
    }

    function initLoginFormListeners() {
      const form = document.getElementById("admin-login-form");
      const loginVersionEl = document.getElementById("admin-login-version");
      if (loginVersionEl) loginVersionEl.textContent = `v${VERSION}`;
      document.getElementById("admin-login-forgot")?.addEventListener("click", handleAdminForgotPassword);
      if (!form) return;
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const email = document.getElementById("admin-login-email")?.value.trim() || "";
        const password = document.getElementById("admin-login-password")?.value || "";
        const submitBtn = form.querySelector("[type='submit']");
        const errorEl = document.getElementById("admin-login-error");
        if (errorEl) { errorEl.hidden = true; errorEl.textContent = ""; }
        setAdminLoginNotice("");
        if (!email || !password) return;
        if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = "Signing in\u2026"; }
        try {
          await doAdminLogin(email, password);
          const emailInput = document.getElementById("admin-login-email");
          const passwordInput = document.getElementById("admin-login-password");
          if (emailInput) emailInput.value = "";
          if (passwordInput) passwordInput.value = "";
          setAdminAuthView("main");
          startAdminUI();
        } catch (err) {
          console.error("Admin sign-in failed.", err);
          const isCredentialError = isInvalidAdminLoginError(err);
          if (errorEl) {
            errorEl.hidden = false;
            errorEl.textContent = isCredentialError
              ? "Incorrect email or password. Please try again."
              : "We couldn't reach the sign-in service right now. Please try again later.";
          }
        } finally {
          if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "Sign in"; }
        }
      });
    }

    function isInvalidAdminLoginError(err) {
      const message = String(err?.message || "").toLowerCase();
      return message.includes("invalid login credentials")
        || message.includes("email not confirmed")
        || err?.status === 400
        || err?.status === 401
        || err?.name === "AuthApiError";
    }

    function setAdminAuthView(view) {
      const loadingScreen = document.getElementById("admin-auth-loading");
      const loginScreen = document.getElementById("admin-login-screen");
      const mainContent = document.getElementById("admin-main-content");

      if (loadingScreen) loadingScreen.hidden = view !== "loading";
      if (loginScreen) loginScreen.hidden = view !== "login";
      if (mainContent) mainContent.hidden = view !== "main";
    }
    // ── End auth ─────────────────────────────────────────────────

    const adminActiveList = document.getElementById("admin-active-list");
    const adminArchivedList = document.getElementById("admin-archived-list");
    const adminActiveSummary = document.getElementById("admin-active-summary");
    const adminArchivedSummary = document.getElementById("admin-archived-summary");
    const adminScreens = Array.from(document.querySelectorAll("[data-admin-screen]"));
    const adminNavButtons = Array.from(document.querySelectorAll("[data-admin-nav]"));
    const adminSettingsButton = document.getElementById("admin-settings-button");
    const adminMealList = document.getElementById("admin-meal-list");
    const adminMealSlotTabs = document.getElementById("admin-meal-slot-tabs");
    const adminMealNoteWrap = document.getElementById("admin-meal-note-wrap");
    const adminMealWeekLabel = document.getElementById("admin-meal-week-label");
    const adminWeekPrevBtn = document.getElementById("admin-week-prev");
    const adminWeekNextBtn = document.getElementById("admin-week-next");
    const adminWeekTodayBtn = document.getElementById("admin-week-today");
    const toastEl = document.getElementById("toast");
    const adminCalEventList = document.getElementById("admin-cal-event-list");
    const adminCalEventsNote = document.getElementById("admin-cal-events-note");
    const adminSavedCountdownList = document.getElementById("admin-saved-countdown-list");
    const adminSavedCountdownsNote = document.getElementById("admin-saved-countdowns-note");
    const adminTodoAddButton = document.getElementById("admin-todo-add-button");
    const adminCountdownAddButton = document.getElementById("admin-countdown-add-button");
    const adminRsvpUnmatchedList = document.getElementById("admin-rsvp-unmatched-list");
    const adminRsvpUnmatchedNote = document.getElementById("admin-rsvp-unmatched-note");
    const adminRsvpConfirmedList = document.getElementById("admin-rsvp-confirmed-list");
    const adminRsvpConfirmedNote = document.getElementById("admin-rsvp-confirmed-note");
    const adminRsvpDeclinedList = document.getElementById("admin-rsvp-declined-list");
    const adminRsvpDeclinedNote = document.getElementById("admin-rsvp-declined-note");
    const adminRsvpPendingList = document.getElementById("admin-rsvp-pending-list");
    const adminRsvpPendingNote = document.getElementById("admin-rsvp-pending-note");
    const adminScorecardList = document.getElementById("admin-scorecard-list");
    const adminScorecardsNote = document.getElementById("admin-scorecards-note");
    const adminScorecardAddButton = document.getElementById("admin-scorecard-add-button");
    const adminCropperOverlay = document.getElementById("admin-cropper");
    const adminCropperImage = document.getElementById("admin-cropper-image");
    const adminCropperConfirmButton = document.getElementById("admin-cropper-confirm");

    // Person color palette: the eight design-system person colors (light values).
    // Anything saved with an older color maps to the nearest one when it is shown.
    const PERSON_COLOR_PALETTE = [
      "#3656a8", "#a2306e", "#136670", "#9a4a26",
      "#6848b0", "#63600f", "#7a4f36", "#4a6b2a"
    ];
    // Scorecard players use the first six person colors (red is never a player color).
    const SCORECARD_PLAYER_COLOR_PALETTE = PERSON_COLOR_PALETTE.slice(0, 6);

    // Screen definitions for settings UI
    const SCREEN_LABELS = {
      upcoming_calendar: "Upcoming Calendar",
      monthly_calendar: "Monthly Calendar",
      todos: "To-Do List",
      meals: "Meal Plan",
      countdowns: "Countdowns",
      scorecards: "Scorecards",
      rsvp: "Wedding RSVP"
    };
    const TIMER_LABELS = {
      upcoming_calendar: "Upcoming Calendar",
      monthly_calendar: "Monthly Calendar",
      todos: "To-Do List",
      meals: "Meal Plan",
      countdowns: "Countdowns",
      scorecards: "Scorecards",
      rsvp: "Wedding RSVP"
    };
    const TIMER_DEFAULTS = { upcoming_calendar: 30, monthly_calendar: 60, todos: 45, meals: 30, countdowns: 15, scorecards: 30, rsvp: 30 };

    function getAdminConfigurableScreens() {
      return getConfigurableDisplayScreenKeys(getAdminHouseholdId());
    }

    function getAdminTimerScreenKeys() {
      return getConfigurableDisplayScreenKeys(getAdminHouseholdId());
    }

    // Loaded from Supabase at admin init; falls back to defaults so todo form always works
    let adminHouseholdSettings = {
      assistant_name: "",
      color_scheme: "light",
      google_cal_id: "",
      household_members: [],
      display_settings: {
        members: []
      }
    };
    let assistantSavePending = false;
    let displaySavePending = false;
    let displayPairingGeneratePending = false;
    let integrationsSavePending = false;
    let accountSavePending = false;
    let membersSavePending = false;
    let pendingMemberRemovalIndex = null;
    let adminHouseholdConfigPromise = null;
    let adminHouseholdConfigLoaded = false;

    let toastTimeoutId = null;
    let adminTodoWritePending = false;
    let adminMealWritePending = false;
    let adminCurrentNote = "";
    let adminNoteWritePending = false;
    let adminScreen = "todos";
    let adminWeekOffset = 0;
    let adminCurrentMonday = null;
    let adminMealPlanRows = [];
    let adminCurrentMealSlot = "dinner";
    let adminMealLibraryEntries = [];
    let adminMealLibraryLoadPromise = null;

    function resetAdminMealLibraryCache() {
      adminMealLibraryEntries = [];
      adminMealLibraryLoadPromise = null;
    }
    let pendingMealLibraryRemovalId = null;
    let mealLibraryDeletePending = false;
    let adminCountdownWritePending = false;
    let adminCountdownEditPending = false;
    let adminModalType = null;
    let adminModalContext = null;
    let adminTodos = [];
    let adminArchivedMonth = (() => {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    })();
    const adminPendingPhotos = new Map();
    let adminCalEvents = [];
    let adminSavedCountdowns = [];
    let adminWeddingSnapshot = null;
    let adminRsvpWritePending = false;
    let adminScorecardWritePending = false;
    let adminScorecards = [];
    let adminScorecardSessionsById = new Map();
    let adminScorecardBonusStateById = new Map();
    let adminScorecardArchiveConfirmId = "";
    const adminScorecardBonusPeekTimerByKey = new Map();
    const adminScorecardBonusAdvanceTimerById = new Map();
    let adminTodoLoadRequestId = 0;
    const refreshingCountdowns = new Set();
    const COUNTDOWN_CUSTOM_PHOTO_BUCKET = "countdown-photos";
    const COUNTDOWN_CUSTOM_PHOTO_EXTENSIONS = ["jpg", "jpeg", "png", "webp"];
    const COUNTDOWN_UPLOAD_MAX_SIDE = 1200;
    const COUNTDOWN_UPLOAD_QUALITY = 0.85;
    let adminCountdownCropper = null;
    let adminCountdownCropState = null;
    let adminCalMonthDate = (() => {
      const d = new Date();
      d.setDate(1);
      d.setHours(0, 0, 0, 0);
      return d;
    })();

    function setAdminConfigDependentUiDisabled(disabled) {
      const elementIds = [
        "settings-assistant-name",
        "settings-assistant-save",
        "settings-member-input",
        "settings-member-add-btn",
        "settings-google-cal-id",
        "settings-display-pairing-generate",
        "settings-display-save",
        "settings-integrations-save"
      ];

      elementIds.forEach((id) => {
        const element = document.getElementById(id);
        if (element) {
          element.disabled = disabled;
        }
      });

      const displayInputs = document.querySelectorAll([
        "#settings-screen-toggles input",
        "#settings-screen-order button",
        "#settings-timer-list input",
        "#settings-color-scheme input",
        "#settings-upcoming-days"
      ].join(", "));
      displayInputs.forEach((element) => {
        element.disabled = disabled;
      });
    }

    async function ensureAdminHouseholdConfigLoaded(forceReload = false) {
      if (forceReload || !adminHouseholdConfigPromise) {
        setAdminConfigDependentUiDisabled(true);
        adminHouseholdConfigLoaded = false;
        adminHouseholdConfigPromise = loadAdminHouseholdConfig()
          .then(() => {
            adminHouseholdConfigLoaded = true;
            setAdminConfigDependentUiDisabled(false);
          })
          .catch((error) => {
            adminHouseholdConfigLoaded = false;
            setAdminConfigDependentUiDisabled(true);
            adminHouseholdConfigPromise = null;
            throw error;
          });
      }

      await adminHouseholdConfigPromise;
      return adminHouseholdConfigLoaded;
    }

    function showToast(message) {
      window.clearTimeout(toastTimeoutId);
      toastEl.textContent = message;
      toastEl.classList.add("is-visible");

      toastTimeoutId = window.setTimeout(() => {
        toastEl.classList.remove("is-visible");
      }, 2800);
    }

    function friendlyLoadMessage() {
      return "Something went wrong loading your data. Please try refreshing.";
    }

    function friendlySaveMessage() {
      return "Something went wrong saving your changes. Please try again.";
    }

    function friendlyDeleteMessage() {
      return "Something went wrong deleting this item. Please try again.";
    }

    function getAdminHouseholdMembers() {
      return Array.isArray(adminHouseholdSettings?.household_members)
        ? adminHouseholdSettings.household_members
        : [];
    }

    function getNextHouseholdMemberColor(members) {
      const normalizedMembers = normalizeHouseholdMembers(members);
      const usedColors = new Set(
        normalizedMembers
          .map((member) => String(member?.color || "").trim().toLowerCase())
          .filter(Boolean)
      );
      const nextUnused = PERSON_COLOR_PALETTE.find((color) => !usedColors.has(color.toLowerCase()));
      if (nextUnused) {
        return nextUnused;
      }

      return PERSON_COLOR_PALETTE[normalizedMembers.length % PERSON_COLOR_PALETTE.length];
    }

    function buildAdminRsvpReviewSkeletonHTML() {
      return Array.from({ length: 4 }, () => `
        <article class="admin-rsvp-review-row admin-skeleton-card" aria-hidden="true">
          <div class="admin-rsvp-review-main">
            <div class="sk" style="width:136px;height:18px;"></div>
            <div class="sk" style="width:110px;height:12px;"></div>
          </div>
          <div class="admin-rsvp-review-side">
            <span class="sk" style="width:92px;height:28px;border-radius:12px;"></span>
          </div>
        </article>
      `).join("");
    }

    function buildAdminRsvpGuestSkeletonHTML() {
      return Array.from({ length: 5 }, () => `
        <article class="admin-rsvp-guest-row admin-skeleton-card" aria-hidden="true">
          <div class="admin-rsvp-guest-main">
            <div class="sk" style="width:160px;height:18px;"></div>
            <div class="sk" style="width:96px;height:12px;"></div>
          </div>
          <span class="sk" style="width:128px;height:30px;border-radius:12px;"></span>
        </article>
      `).join("");
    }

    function renderAdminSettingsSkeleton() {
      const membersList = document.getElementById("settings-members-list");
      const orderList = document.getElementById("settings-screen-order");
      const timerList = document.getElementById("settings-timer-list");
      const configurableScreens = getAdminConfigurableScreens();
      const timerScreenKeys = getAdminTimerScreenKeys();
      const assistantInput = document.getElementById("settings-assistant-name");
      const memberInput = document.getElementById("settings-member-input");
      const googleCalInput = document.getElementById("settings-google-cal-id");
      const upcomingDays = document.getElementById("settings-upcoming-days");

      if (membersList) {
        membersList.innerHTML = Array.from({ length: 3 }, () => `
          <div class="admin-settings-member-row admin-skeleton-card" aria-hidden="true">
            <span class="sk" style="width:13px;height:13px;border-radius:50%;"></span>
            <span class="sk" style="width:132px;height:16px;"></span>
          </div>
        `).join("");
      }

      if (orderList) {
        orderList.innerHTML = Array.from({ length: configurableScreens.length }, () => `
          <li class="admin-settings-order-item admin-skeleton-card" aria-hidden="true">
            <span class="sk" style="width:150px;height:16px;"></span>
            <div class="admin-settings-order-arrows">
              <span class="sk" style="width:28px;height:28px;border-radius:8px;"></span>
              <span class="sk" style="width:28px;height:28px;border-radius:8px;"></span>
            </div>
          </li>
        `).join("");
      }

      if (timerList) {
        timerList.innerHTML = Array.from({ length: timerScreenKeys.length }, () => `
          <div class="admin-settings-timer-row admin-skeleton-card" aria-hidden="true">
            <span class="sk" style="width:132px;height:16px;"></span>
            <span class="sk" style="width:68px;height:36px;border-radius:8px;"></span>
            <span class="sk" style="width:18px;height:12px;"></span>
          </div>
        `).join("");
      }

      [assistantInput, memberInput, googleCalInput, upcomingDays].forEach((element) => {
        if (!element) return;
        element.value = "";
        element.classList.add("admin-input--skeleton");
      });
    }

    function clearFieldError(input) {
      if (!input) return;
      input.removeAttribute("aria-invalid");
      input.style.borderColor = "";
      const field = input.closest(".admin-field");
      const errorEl = field && field.querySelector(".admin-field-error");
      if (errorEl) {
        errorEl.remove();
      }
    }

    function setFieldError(input, message) {
      if (!input) return;
      clearFieldError(input);
      input.setAttribute("aria-invalid", "true");
      input.style.borderColor = "var(--danger)";
      const field = input.closest(".admin-field");
      if (!field) return;
      const errorEl = document.createElement("div");
      errorEl.className = "admin-field-error";
      errorEl.textContent = message;
      field.appendChild(errorEl);
    }

    function validatePositiveIntegerField(form, fieldName, message) {
      const input = form.querySelector(`[name='${fieldName}']`);
      if (!input) return null;
      const rawValue = String(input.value || "").trim();
      const parsedValue = Number(rawValue);
      if (!rawValue || !Number.isInteger(parsedValue) || parsedValue <= 0) {
        setFieldError(input, message);
        input.focus();
        return null;
      }
      clearFieldError(input);
      return parsedValue;
    }

    function setModalSaving(isBusy, defaultLabel) {
      const btn = document.querySelector("#admin-modal-body [type='submit']");
      if (btn) {
        btn.disabled = isBusy;
        if (isBusy) {
          if (!btn.dataset.savedLabel) btn.dataset.savedLabel = btn.textContent;
          btn.textContent = "Saving\u2026";
        } else {
          btn.textContent = defaultLabel || btn.dataset.savedLabel || "Save";
          delete btn.dataset.savedLabel;
        }
      }
    }

    function openAdminModal(title, bodyHTML) {
      const modal = document.getElementById("admin-modal");
      const modalTitle = document.getElementById("admin-modal-title");
      const modalBody = document.getElementById("admin-modal-body");
      if (!modal || !modalTitle || !modalBody) return;
      modalTitle.textContent = title;
      modalBody.innerHTML = bodyHTML;
      modal.hidden = false;
      document.body.style.overflow = "hidden";
      const firstInput = modalBody.querySelector("input:not([type='hidden']), select, textarea");
      if (firstInput) {
        firstInput.focus();
        if (firstInput.value && (firstInput.type === "text" || firstInput.type === "number")) {
          firstInput.setSelectionRange(firstInput.value.length, firstInput.value.length);
        }
      }
      refreshIcons();
    }

    function closeAdminModal() {
      closeCountdownPhotoCropper({ preserveFileInput: false });
      const modal = document.getElementById("admin-modal");
      if (!modal || modal.hidden) return;
      adminScorecardArchiveConfirmId = "";
      modal.hidden = true;
      const modalBody = document.getElementById("admin-modal-body");
      if (modalBody) modalBody.innerHTML = "";
      document.body.style.overflow = "";
      // Clean up any pending photos
      if (adminModalType === "edit-countdown" && adminModalContext && adminModalContext.id) {
        clearPendingCountdownPhoto(adminModalContext.id);
      } else if (adminModalType === "add-countdown") {
        clearPendingCountdownPhoto("modal-create");
      }
      adminModalType = null;
      adminModalContext = null;
    }

    function handleEscapeKey(event) {
      if (event.key !== "Escape") return;
      if (adminCropperOverlay && !adminCropperOverlay.hidden) {
        closeCountdownPhotoCropper({ preserveFileInput: false });
        return;
      }
      closeAdminModal();
    }

    function handleAdminModalClick(event) {
      if (event.target.closest("[data-action='close-photo-cropper']")) {
        closeCountdownPhotoCropper({ preserveFileInput: false });
        return;
      }
      if (event.target.classList.contains("admin-modal-backdrop")) {
        closeAdminModal();
        return;
      }
      if (event.target.closest("[data-action='close-modal']")) {
        closeAdminModal();
        return;
      }
      const mealSuggestion = event.target.closest("[data-meal-suggestion]");
      if (mealSuggestion) {
        const form = mealSuggestion.closest("form[data-modal-form='meal']");
        const input = form && form.querySelector("[name='meal_name']");
        if (input) {
          input.value = mealSuggestion.getAttribute("data-meal-suggestion") || "";
          hideMealTypeaheadList(form);
          input.focus();
        }
        return;
      }
      const mealLibraryRemoveBtn = event.target.closest("[data-meal-library-remove]");
      if (mealLibraryRemoveBtn) {
        pendingMealLibraryRemovalId = mealLibraryRemoveBtn.getAttribute("data-meal-library-remove");
        renderMealLibraryModalList();
        return;
      }
      const mealLibraryCancelBtn = event.target.closest("[data-meal-library-cancel]");
      if (mealLibraryCancelBtn) {
        pendingMealLibraryRemovalId = null;
        renderMealLibraryModalList();
        return;
      }
      const mealLibraryConfirmBtn = event.target.closest("[data-meal-library-confirm]");
      if (mealLibraryConfirmBtn) {
        deleteAdminMealLibraryEntry(mealLibraryConfirmBtn.getAttribute("data-meal-library-confirm"));
        return;
      }
      const promptRemoveTodoBtn = event.target.closest("[data-action='prompt-remove-todo']");
      if (promptRemoveTodoBtn) {
        const todoId = promptRemoveTodoBtn.getAttribute("data-todo-id");
        const todo = Array.isArray(adminTodos)
          ? adminTodos.find((item) => item.id === todoId)
          : null;
        if (todo) {
          openAdminTodoDeleteModal(todo);
        }
        return;
      }
      const removeTodoBtn = event.target.closest("[data-action='confirm-remove-todo']");
      if (removeTodoBtn) {
        removeAdminTodo(removeTodoBtn.getAttribute("data-todo-id"));
        return;
      }
      const removeTodoOccurrenceBtn = event.target.closest("[data-action='remove-todo-occurrence']");
      if (removeTodoOccurrenceBtn) {
        removeAdminRecurringTodoOccurrence(removeTodoOccurrenceBtn.getAttribute("data-todo-id"));
        return;
      }
      const removeTodoSeriesBtn = event.target.closest("[data-action='remove-todo-series']");
      if (removeTodoSeriesBtn) {
        removeAdminTodoSeries(removeTodoSeriesBtn.getAttribute("data-todo-id"));
        return;
      }
      const linkSuggestionBtn = event.target.closest("[data-action='link-rsvp-party']");
      if (linkSuggestionBtn) {
        const partyId = linkSuggestionBtn.getAttribute("data-party-id");
        const rsvpId = linkSuggestionBtn.getAttribute("data-rsvp-id");
        if (partyId && rsvpId) {
          linkInvitedPartyToRsvp(partyId, rsvpId);
        }
        return;
      }
      const selectLinkedRsvpBtn = event.target.closest("[data-action='select-linked-rsvp']");
      if (selectLinkedRsvpBtn) {
        const form = selectLinkedRsvpBtn.closest("form[data-modal-form='rsvp-party']");
        if (!form) return;
        const rsvpIdInput = form.querySelector("[name='linked_rsvp_id']");
        const label = form.querySelector("[data-role='linked-rsvp-name']");
        const selectedName = selectLinkedRsvpBtn.getAttribute("data-rsvp-name") || "Matched RSVP";
        const selectedId = selectLinkedRsvpBtn.getAttribute("data-rsvp-id") || "";
        if (rsvpIdInput) rsvpIdInput.value = selectedId;
        if (label) label.textContent = selectedName;
        form.querySelectorAll(".admin-rsvp-search-result").forEach((row) => row.classList.remove("is-selected"));
        selectLinkedRsvpBtn.classList.add("is-selected");
        return;
      }
      const unlinkBtn = event.target.closest("[data-action='unlink-rsvp-party']");
      if (unlinkBtn) {
        const form = unlinkBtn.closest("form[data-modal-form='rsvp-party']");
        if (!form) return;
        const rsvpIdInput = form.querySelector("[name='linked_rsvp_id']");
        const label = form.querySelector("[data-role='linked-rsvp-name']");
        if (rsvpIdInput) rsvpIdInput.value = "";
        if (label) label.textContent = "No linked RSVP";
        form.querySelectorAll(".admin-rsvp-search-result").forEach((row) => row.classList.remove("is-selected"));
        return;
      }
      const confirmLowConfidenceBtn = event.target.closest("[data-action='review-confirm-low-confidence']");
      if (confirmLowConfidenceBtn) {
        const rsvpId = confirmLowConfidenceBtn.getAttribute("data-rsvp-id");
        const partyId = confirmLowConfidenceBtn.getAttribute("data-party-id");
        if (rsvpId && partyId) {
          confirmLowConfidenceReview(rsvpId, partyId);
        }
        return;
      }
      const relinkBtn = event.target.closest("[data-action='review-relink']");
      if (relinkBtn) {
        const rsvpId = relinkBtn.getAttribute("data-rsvp-id");
        const partyId = relinkBtn.getAttribute("data-party-id");
        if (rsvpId && partyId) {
          unlinkPartyAndReopenReview(partyId, rsvpId);
        }
        return;
      }
      const promptDismissReviewBtn = event.target.closest("[data-action='prompt-dismiss-review-rsvp']");
      if (promptDismissReviewBtn) {
        const rsvpId = promptDismissReviewBtn.getAttribute("data-rsvp-id");
        if (rsvpId) {
          promptDismissReviewRsvp(rsvpId);
        }
        return;
      }
      const confirmDismissReviewBtn = event.target.closest("[data-action='confirm-dismiss-review-rsvp']");
      if (confirmDismissReviewBtn) {
        const rsvpId = confirmDismissReviewBtn.getAttribute("data-rsvp-id");
        if (rsvpId) {
          dismissReviewRsvp(rsvpId);
        }
        return;
      }
      if (event.target.closest("[data-action='get-photo-modal']")) {
        handleGetPhotoModal();
        return;
      }
      const viewPhotoBtn = event.target.closest("[data-action='view-photo']");
      if (viewPhotoBtn) {
        openAdminLightbox(
          viewPhotoBtn.getAttribute("data-full-url"),
          viewPhotoBtn.getAttribute("data-credit")
        );
        return;
      }
      const removePhotoBtn = event.target.closest("[data-action='remove-photo-modal']");
      if (removePhotoBtn) {
        // Stage the removal — only persist to Supabase when the user clicks Save
        const preview = removePhotoBtn.closest(".admin-edit-photo-preview");
        if (preview) preview.hidden = true;
        const form = removePhotoBtn.closest("form");
        const removeType = removePhotoBtn.getAttribute("data-remove-type") || "unsplash";
        const hiddenName = removeType === "custom" ? "remove_custom_photo" : "remove_unsplash_photo";
        if (form && !form.querySelector(`[name='${hiddenName}']`)) {
          const hidden = document.createElement("input");
          hidden.type = "hidden";
          hidden.name = hiddenName;
          hidden.value = "1";
          form.appendChild(hidden);
        }
        syncCountdownPhotoUi(form);
        return;
      }
      const clearPendingPhotoBtn = event.target.closest("[data-action='clear-pending-photo-modal']");
      if (clearPendingPhotoBtn) {
        const form = clearPendingPhotoBtn.closest("form[data-modal-form='countdown']");
        clearCountdownPendingPhotoFromForm(form, clearPendingPhotoBtn.getAttribute("data-clear-kind") || "");
        return;
      }
      const addPlayerBtn = event.target.closest("[data-action='add-scorecard-player']");
      if (addPlayerBtn) {
        const list = document.querySelector(".admin-scorecard-player-list");
        if (!list || list.children.length >= 6) return;
        list.insertAdjacentHTML("beforeend", buildScorecardPlayerRowHTML({
          name: "",
          color: SCORECARD_PLAYER_COLOR_PALETTE[list.children.length % SCORECARD_PLAYER_COLOR_PALETTE.length]
        }, list.children.length));
        refreshIcons();
        return;
      }
      const removePlayerBtn = event.target.closest("[data-action='remove-scorecard-player']");
      if (removePlayerBtn) {
        const list = removePlayerBtn.closest(".admin-scorecard-player-list");
        if (!list || list.children.length <= 2) {
          showToast("Scorecards need at least 2 players.");
          return;
        }
        removePlayerBtn.closest(".admin-scorecard-player-row")?.remove();
        return;
      }
      const addIncrementBtn = event.target.closest("[data-action='add-scorecard-increment']");
      if (addIncrementBtn) {
        const list = document.querySelector(".admin-scorecard-increment-list");
        if (!list) return;
        list.insertAdjacentHTML("beforeend", buildScorecardIncrementRowHTML("", list.children.length));
        refreshIcons();
        return;
      }
      const removeIncrementBtn = event.target.closest("[data-action='remove-scorecard-increment']");
      if (removeIncrementBtn) {
        const list = removeIncrementBtn.closest(".admin-scorecard-increment-list");
        if (!list || list.children.length <= 1) {
          showToast("Add at least one increment value.");
          return;
        }
        removeIncrementBtn.closest(".admin-scorecard-increment-row")?.remove();
        return;
      }
      const editScorecardBtn = event.target.closest("[data-action='edit-scorecard-config']");
      if (editScorecardBtn) {
        openScorecardEditModal(editScorecardBtn.getAttribute("data-scorecard-id"));
        return;
      }
      const deleteScorecardBtn = event.target.closest("[data-action='delete-scorecard']");
      if (deleteScorecardBtn) {
        deleteScorecard(deleteScorecardBtn.getAttribute("data-scorecard-id"));
        return;
      }
      if (adminModalType === "scorecard-winner" && adminScorecardArchiveConfirmId) {
        const archiveWinnerBtn = event.target.closest("[data-action='scorecard-archive']");
        if (!archiveWinnerBtn) {
          adminScorecardArchiveConfirmId = "";
          rerenderScorecardWinnerModal();
          return;
        }
      }
      const adjustScoreBtn = event.target.closest("[data-action='scorecard-adjust-score']");
      if (adjustScoreBtn) {
        adjustScorecardScore(
          adjustScoreBtn.getAttribute("data-scorecard-id"),
          adjustScoreBtn.getAttribute("data-player-name"),
          Number(adjustScoreBtn.getAttribute("data-increment"))
        );
        return;
      }
      const newGameBtn = event.target.closest("[data-action='scorecard-new-game']");
      if (newGameBtn) {
        startNextScorecardGame(newGameBtn.getAttribute("data-scorecard-id"));
        return;
      }
      const archiveScorecardBtn = event.target.closest("[data-action='scorecard-archive']");
      if (archiveScorecardBtn) {
        const scorecardId = archiveScorecardBtn.getAttribute("data-scorecard-id");
        if (adminScorecardArchiveConfirmId === scorecardId) {
          archiveScorecard(scorecardId);
          return;
        }
        adminScorecardArchiveConfirmId = scorecardId;
        rerenderScorecardWinnerModal();
        return;
      }
      const undoScoreBtn = event.target.closest("[data-action='scorecard-undo']");
      if (undoScoreBtn) {
        undoScorecardAction(undoScoreBtn.getAttribute("data-scorecard-id"));
        return;
      }
      const scoreLogBtn = event.target.closest("[data-action='scorecard-open-log']");
      if (scoreLogBtn) {
        openScorecardLogModal(
          scoreLogBtn.getAttribute("data-scorecard-id"),
          adminModalContext?.filter || "month"
        );
        return;
      }
      const closeScoreLogBtn = event.target.closest("[data-action='scorecard-close-log']");
      if (closeScoreLogBtn) {
        openScorecardManageModal(
          closeScoreLogBtn.getAttribute("data-scorecard-id"),
          closeScoreLogBtn.getAttribute("data-filter") || "month"
        );
        return;
      }
      const historyFilterBtn = event.target.closest("[data-action='scorecard-history-filter']");
      if (historyFilterBtn) {
        adminModalContext = {
          scorecardId: historyFilterBtn.getAttribute("data-scorecard-id"),
          filter: historyFilterBtn.getAttribute("data-filter")
        };
        rerenderScorecardManageModal();
        return;
      }
      const bonusRoundBtn = event.target.closest("[data-action='scorecard-bonus-round']");
      if (bonusRoundBtn) {
        beginScorecardBonusRound(bonusRoundBtn.getAttribute("data-scorecard-id"));
        return;
      }
      const bonusLockBtn = event.target.closest("[data-action='scorecard-bonus-lock']");
      if (bonusLockBtn) {
        const scorecardId = bonusLockBtn.getAttribute("data-scorecard-id");
        const playerName = bonusLockBtn.getAttribute("data-player-name");
        const input = Array.from(document.querySelectorAll("#admin-modal-body [data-scorecard-bonus-input]")).find((element) =>
          element.getAttribute("data-scorecard-bonus-input") === `${scorecardId}:${playerName}`
        );
        lockAdminScorecardBonusWager(scorecardId, playerName, input?.value);
        return;
      }
      const bonusPeekBtn = event.target.closest("[data-action='scorecard-bonus-peek']");
      if (bonusPeekBtn) {
        const target = String(bonusPeekBtn.getAttribute("data-scorecard-bonus-peek-target") || "");
        const [scorecardId, ...playerParts] = target.split(":");
        const playerName = playerParts.join(":");
        if (scorecardId && playerName) {
          triggerAdminBonusPeek(scorecardId, playerName);
        }
        return;
      }
      const revealWagersBtn = event.target.closest("[data-action='scorecard-bonus-reveal']");
      if (revealWagersBtn) {
        revealScorecardBonusWagers(revealWagersBtn.getAttribute("data-scorecard-id"));
        return;
      }
      const backRevealBtn = event.target.closest("[data-action='scorecard-bonus-back']");
      if (backRevealBtn) {
        backOutOfAdminBonusReveal(backRevealBtn.getAttribute("data-scorecard-id"));
        return;
      }
      const cancelBonusBtn = event.target.closest("[data-action='scorecard-bonus-cancel']");
      if (cancelBonusBtn) {
        cancelScorecardBonusRound(cancelBonusBtn.getAttribute("data-scorecard-id"));
        return;
      }
      const endGameBtn = event.target.closest("[data-action='scorecard-end-game']");
      if (endGameBtn) {
        endScorecardGame(endGameBtn.getAttribute("data-scorecard-id"));
        return;
      }
    }

    function handleAdminModalSubmit(event) {
      const form = event.target.closest("form[data-modal-form]");
      if (!form) return;
      event.preventDefault();
      const formType = form.getAttribute("data-modal-form");
      const formData = new FormData(form);

      if (formType === "todo") {
        const todoTitle = String(formData.get("title") || "").trim();
        if (!todoTitle) {
          const titleInput = form.querySelector("[name='title']");
          if (titleInput) {
            titleInput.style.borderColor = "var(--danger)";
            titleInput.focus();
            titleInput.addEventListener("input", () => { titleInput.style.borderColor = ""; }, { once: true });
          }
          return;
        }
        if (adminModalType === "edit-todo") {
          updateAdminTodo(adminModalContext.id, formData);
        } else {
          createAdminTodo(formData);
        }
      } else if (formType === "meal") {
        const dayOfWeek = Number(form.getAttribute("data-meal-day"));
        const mealName = String(formData.get("meal_name") || "").trim();
        const mealType = normalizeMealType(formData.get("meal_type"));
        if (!mealName) {
          const nameInput = form.querySelector("[name='meal_name']");
          if (nameInput) nameInput.focus();
          return;
        }
        saveAdminMeal(dayOfWeek, mealName, mealType);
      } else if (formType === "note") {
        saveAdminMealNote(formData);
      } else if (formType === "meal-types") {
        saveMealTypeSettings();
      } else if (formType === "meal-slot-labels") {
        const mealSlotLabels = {};
        MEAL_SLOT_ORDER.forEach((slot) => {
          const trimmed = String(formData.get(`meal_slot_label_${slot}`) || "").trim();
          if (trimmed && trimmed !== MEAL_SLOT_LABELS[slot]) mealSlotLabels[slot] = trimmed.slice(0, 30);
        });
        saveMealSlotLabels(mealSlotLabels);
      } else if (formType === "countdown") {
        if (adminModalType === "edit-countdown") {
          const id = form.getAttribute("data-countdown-id");
          const originalName = form.getAttribute("data-original-name");
          const name = String(formData.get("name") || "").trim();
          const eventDate = String(formData.get("event_date") || "").trim();
          const icon = String(formData.get("icon") || "").trim() || "calendar";
          const daysBeforeRaw = String(formData.get("days_before_visible") || "").trim();
          const daysBeforeVisible = daysBeforeRaw !== "" ? parseInt(daysBeforeRaw, 10) || null : null;
          const photoKeyword = String(formData.get("photo_keyword") || "").trim();
          const removeUnsplashPhoto = formData.get("remove_unsplash_photo") === "1";
          const removeCustomPhoto = formData.get("remove_custom_photo") === "1";
          const hadUnsplashPhoto = form.getAttribute("data-had-unsplash-photo") === "1";
          const hadCustomPhoto = form.getAttribute("data-had-custom-photo") === "1";
          if (!name || !eventDate || adminCountdownEditPending) return;
          if (!validateCountdownLengths(form)) return;
          updateAdminCountdown(id, name, eventDate, icon, daysBeforeVisible, photoKeyword, originalName, {
            cardFields: collectCountdownCardFields(formData),
            removeUnsplashPhoto,
            removeCustomPhoto,
            hadUnsplashPhoto,
            hadCustomPhoto
          });
        } else {
          if (!validateCountdownLengths(form)) return;
          saveAdminCountdown(formData);
        }
      } else if (formType === "rsvp-party") {
        if (adminRsvpWritePending) return;
        const invitedCount = validatePositiveIntegerField(form, "invited_count", "Invited count must be at least 1.");
        if (invitedCount === null) return;
        saveAdminInvitedParty(formData, invitedCount);
      } else if (formType === "review-guest-count") {
        if (adminRsvpWritePending) return;
        saveReviewGuestCount(formData);
      } else if (formType === "review-merge-duplicate") {
        if (adminRsvpWritePending) return;
        mergeDuplicateReview(formData);
      } else if (formType === "scorecard-save") {
        saveScorecardFromForm(form);
      } else if (formType === "scorecard-bonus-results") {
        const scorecardId = String(form.getAttribute("data-scorecard-id") || "").trim();
        const scorecard = getAdminScorecardById(scorecardId);
        const localBonusState = getAdminLocalBonusState(scorecardId);
        if (!scorecard || !localBonusState || !localBonusState.revealed) return;
        const wagerResults = {};
        scorecard.players.forEach((player) => {
          wagerResults[player.id] = String(formData.get(`result_${player.id}`) || localBonusState.results[player.id] || "incorrect");
        });
        applyScorecardBonusResults(scorecardId, wagerResults, localBonusState);
      }
    }

    function handleAdminModalMouseDown(event) {
      // Prevent the suggestion button from stealing focus so the input's focusout
      // handler doesn't hide the list before the click handler can select it.
      if (event.target.closest("[data-meal-suggestion]")) {
        event.preventDefault();
      }
    }

    function handleAdminModalFocusIn(event) {
      const input = event.target.closest("[name='meal_name']");
      if (!input) return;
      const form = input.closest("form[data-modal-form='meal']");
      if (form) renderMealTypeaheadSuggestions(form, input.value);
    }

    function handleAdminModalFocusOut(event) {
      const input = event.target.closest("[name='meal_name']");
      if (!input) return;
      const form = input.closest("form[data-modal-form='meal']");
      if (form) hideMealTypeaheadList(form);
    }

    function handleAdminModalChange(event) {
      const typeSelect = event.target.closest("[name='meal_type']");
      if (typeSelect) {
        const form = typeSelect.closest("form[data-modal-form='meal']");
        const nameInput = form && form.querySelector("[name='meal_name']");
        if (form && nameInput) {
          renderMealTypeaheadSuggestions(form, nameInput.value);
        }
        return;
      }

      if (event.target.closest("[data-meal-library-type-filter], [data-meal-library-slot-filter]")) {
        renderMealLibraryModalList();
      }
    }

    function handleAdminModalInput(event) {
      const countdownForm = event.target.closest("form[data-modal-form='countdown']");
      if (countdownForm && ["name", "location_name", "location_detail", "description", "all_day"].includes(event.target.name)) {
        syncCountdownFormExtras(countdownForm);
        return;
      }

      const mealNameInput = event.target.closest("[name='meal_name']");
      if (mealNameInput) {
        const form = mealNameInput.closest("form[data-modal-form='meal']");
        if (form) renderMealTypeaheadSuggestions(form, mealNameInput.value);
        return;
      }

      const mealLibrarySearchInput = event.target.closest("[data-meal-library-search]");
      if (mealLibrarySearchInput) {
        renderMealLibraryModalList();
        return;
      }

      const countdownFileInput = event.target.closest("input[name='custom_photo_file']");
      if (countdownFileInput) {
        handleCountdownCustomPhotoSelection(countdownFileInput);
        return;
      }

      if (event.target.matches("[name='invited_count']")) {
        clearFieldError(event.target);
      }

      const bonusInput = event.target.closest("[data-scorecard-bonus-input]");
      if (bonusInput) {
        const sanitized = sanitizeBonusWagerInputValue(bonusInput.value);
        if (bonusInput.value !== sanitized) {
          bonusInput.value = sanitized;
        }
        const target = String(bonusInput.getAttribute("data-scorecard-bonus-input") || "");
        const [scorecardId, ...playerParts] = target.split(":");
        const playerName = playerParts.join(":");
        const localBonusState = getAdminLocalBonusState(scorecardId);
        const scorecard = getAdminScorecardById(scorecardId);
        const playerId = getScorecardPlayerId(scorecard?.players, playerName);
        if (localBonusState && playerId && !Number.isFinite(Number(localBonusState.wagers[playerId]))) {
          const maxValue = Number(bonusInput.getAttribute("data-scorecard-bonus-max")) || 0;
          const nextError = sanitized !== "" && Number(sanitized) > maxValue
            ? `Max wager: ${formatScorecardScore(maxValue)}`
            : "";
          setAdminLocalBonusState(scorecardId, {
            ...localBonusState,
            draftWagers: {
              ...localBonusState.draftWagers,
              [playerId]: sanitized
            },
            wagerErrors: {
              ...localBonusState.wagerErrors,
              [playerId]: nextError
            }
          });
          const peekButton = Array.from(document.querySelectorAll("#admin-modal-body [data-action='scorecard-bonus-peek']")).find((element) =>
            element.getAttribute("data-scorecard-bonus-peek-target") === target
          );
          if (peekButton) {
            peekButton.disabled = sanitized === "";
          }
          const errorEl = Array.from(document.querySelectorAll("#admin-modal-body [data-scorecard-bonus-error]")).find((element) =>
            element.getAttribute("data-scorecard-bonus-error") === target
          );
          if (errorEl) {
            errorEl.textContent = nextError;
            errorEl.hidden = nextError === "";
          }
        }
        return;
      }

      const bonusResultInput = event.target.closest("input[name^='result_']");
      if (bonusResultInput) {
        const form = bonusResultInput.closest("form[data-modal-form='scorecard-bonus-results']");
        const scorecardId = String(form?.getAttribute("data-scorecard-id") || "").trim();
        const localBonusState = getAdminLocalBonusState(scorecardId);
        if (!localBonusState) {
          return;
        }

        const playerId = String(bonusResultInput.name || "").replace(/^result_/, "");
        if (!playerId) {
          return;
        }

        setAdminLocalBonusState(scorecardId, {
          ...localBonusState,
          phase: "results",
          results: {
            ...localBonusState.results,
            [playerId]: bonusResultInput.value
          }
        });
        rerenderScorecardManageModal();
        return;
      }

      const primaryRsvpRadio = event.target.closest("input[name='primary_rsvp_id']");
      if (primaryRsvpRadio) {
        const form = primaryRsvpRadio.closest("form[data-modal-form='review-merge-duplicate']");
        const guestCountInput = form && form.querySelector("[name='guest_count']");
        const selectedGuestCount = primaryRsvpRadio.getAttribute("data-guest-count");
        if (guestCountInput && selectedGuestCount !== null) {
          guestCountInput.value = selectedGuestCount || "0";
        }
        return;
      }

      const reviewInput = event.target.closest("[data-rsvp-search-input='review']");
      if (reviewInput) {
        const rsvpId = reviewInput.getAttribute("data-rsvp-id");
        const modal = reviewInput.closest("#admin-modal-body");
        const results = modal && modal.querySelector(`[data-rsvp-search-results="${rsvpId}"]`);
        if (results && rsvpId) {
          const matches = getManualSearchMatches(
            reviewInput.value,
            adminWeddingSnapshot?.invitedParties?.filter((party) => !party.rsvpId) || []
          );
          results.innerHTML = buildManualPartySearchResultsHTML(matches, rsvpId);
        }
        return;
      }

      const input = event.target.closest("[data-rsvp-search-input='modal']");
      if (!input) return;

      const form = input.closest("form[data-modal-form='rsvp-party']");
      if (!form) return;

      const partyId = String(form.querySelector("[name='party_id']")?.value || "");
      const party = adminWeddingSnapshot?.invitedParties?.find((item) => item.id === partyId);
      if (!party) return;

      const selectedLinkedRsvpId = String(form.querySelector("[name='linked_rsvp_id']")?.value || "");
      const { options } = getAvailableRsvpLinkOptions(party);
      const filtered = options.filter((rsvp) =>
        normalizeMatchName(rsvp.name).includes(normalizeMatchName(input.value))
      );
      const results = form.querySelector(".admin-rsvp-search-results--modal");
      if (results) {
        results.innerHTML = buildLinkedRsvpOptionListHTML(filtered, selectedLinkedRsvpId);
      }
    }

    function setAdminScreen(nextScreen) {
      if (nextScreen === "rsvp" && !isRsvpDisplayScreenAvailable(getAdminHouseholdId())) {
        nextScreen = "todos";
      }

      adminScreen = nextScreen;

      adminScreens.forEach((screen) => {
        const isActive = screen.getAttribute("data-admin-screen") === nextScreen;
        screen.hidden = !isActive;
        screen.classList.toggle("is-active", isActive);
      });

      adminNavButtons.forEach((button) => {
        const isActive = button.getAttribute("data-admin-nav") === nextScreen;
        button.classList.toggle("is-active", isActive);
        if (isActive) {
          button.setAttribute("aria-current", "page");
        } else {
          button.removeAttribute("aria-current");
        }
      });

      if (adminSettingsButton) {
        const isSettings = nextScreen === "settings";
        adminSettingsButton.classList.toggle("is-active", isSettings);
        if (isSettings) {
          adminSettingsButton.setAttribute("aria-current", "page");
        } else {
          adminSettingsButton.removeAttribute("aria-current");
        }
      }
    }

    function syncAdminRsvpVisibility() {
      const rsvpNavButton = document.querySelector("[data-admin-nav='rsvp']");
      const rsvpScreen = document.querySelector("[data-admin-screen='rsvp']");
      const rsvpEnabled = isRsvpDisplayScreenAvailable(getAdminHouseholdId());

      if (rsvpNavButton) {
        rsvpNavButton.hidden = !rsvpEnabled;
        rsvpNavButton.style.display = rsvpEnabled ? "" : "none";
      }

      if (rsvpScreen) {
        rsvpScreen.hidden = !rsvpEnabled || adminScreen !== "rsvp";
        rsvpScreen.style.display = rsvpEnabled ? "" : "none";
        if (!rsvpEnabled) {
          rsvpScreen.classList.remove("is-active");
        }
      }
    }

    function openAdminSettings() {
      syncAdminRsvpVisibility();
      setAdminScreen("settings");
      renderAdminSettingsSkeleton();
      loadAdminAccountSettings();
      loadAdminScorecards();
      ensureAdminHouseholdConfigLoaded()
        .then(() => loadAdminSettings())
        .catch(() => showToast(friendlyLoadMessage()));
    }

    function handleAdminNavClick(event) {
      const button = event.target.closest("[data-admin-nav]");

      if (!button) {
        return;
      }

      const target = button.getAttribute("data-admin-nav");
      setAdminScreen(target);

      if (target === "countdowns") {
        loadAdminCountdowns();
      }

      if (target === "rsvp") {
        loadAdminRsvpScreen();
      }

      if (target === "scorecards") {
        loadAdminScorecards();
      }
    }

    async function initAdminMode() {
      document.body.classList.add("admin-mode");
      displayApp.hidden = true;
      adminApp.hidden = false;
      setAdminAuthView("loading");
      initLoginFormListeners();

      const session = await checkAdminAuthSession();
      if (!session) {
        setAdminAuthView("login");
        return;
      }

      const client = getSupabaseClient();
      const userRow = await lookupAdminUserRow(session.user.id);
      if (!userRow?.household_id) {
        if (client) {
          try {
            await client.auth.signOut();
          } catch {}
        }
        adminCurrentHouseholdId = DISPLAY_HOUSEHOLD_ID;
        adminCurrentUser = null;
        setAdminAuthView("login");
        return;
      }

      adminCurrentHouseholdId = userRow.household_id;
      adminCurrentUser = buildAdminCurrentUser(session.user.id, userRow);
      setAdminAuthView("main");
      startAdminUI();
    }

    function startAdminUI() {
      if (adminUiStarted) return;
      adminUiStarted = true;
      applyAdminTheme(adminCurrentUser?.preferences?.admin_theme);
      syncAdminRsvpVisibility();
      setAdminScreen("todos");
      adminNavButtons.forEach((button) => button.addEventListener("click", handleAdminNavClick));
      adminActiveList.addEventListener("click", handleAdminActiveListClick);
      adminActiveList.addEventListener("keydown", handleAdminActiveListKeydown);
      adminMealList.addEventListener("click", handleAdminMealListClick);
      if (adminMealSlotTabs) adminMealSlotTabs.addEventListener("click", handleAdminMealSlotTabClick);
      if (adminRsvpUnmatchedList) {
        adminRsvpUnmatchedList.addEventListener("click", handleAdminRsvpListClick);
        adminRsvpUnmatchedList.addEventListener("input", handleAdminRsvpUnmatchedInput);
      }
      if (adminRsvpConfirmedList) adminRsvpConfirmedList.addEventListener("click", handleAdminRsvpListClick);
      if (adminRsvpDeclinedList) adminRsvpDeclinedList.addEventListener("click", handleAdminRsvpListClick);
      if (adminRsvpPendingList) adminRsvpPendingList.addEventListener("click", handleAdminRsvpListClick);
      if (adminScorecardList) adminScorecardList.addEventListener("click", handleAdminScorecardListClick);
      if (adminSettingsButton) adminSettingsButton.addEventListener("click", openAdminSettings);
      if (adminMealNoteWrap) adminMealNoteWrap.addEventListener("click", handleAdminMealNoteClick);
      adminWeekPrevBtn.addEventListener("click", handleAdminWeekPrev);
      adminWeekNextBtn.addEventListener("click", handleAdminWeekNext);
      if (adminWeekTodayBtn) adminWeekTodayBtn.addEventListener("click", handleAdminWeekToday);
      adminCalEventList.addEventListener("click", handleAdminCountdownCalListClick);
      adminSavedCountdownList.addEventListener("click", handleAdminSavedCountdownListClick);
      if (adminTodoAddButton) adminTodoAddButton.addEventListener("click", openAddTodoModal);
      const archiveMonthPrev = document.getElementById("admin-archive-month-prev");
      const archiveMonthNext = document.getElementById("admin-archive-month-next");
      if (archiveMonthPrev) archiveMonthPrev.addEventListener("click", handleArchiveMonthPrev);
      if (archiveMonthNext) archiveMonthNext.addEventListener("click", handleArchiveMonthNext);
      if (adminCountdownAddButton) adminCountdownAddButton.addEventListener("click", () => openAddCountdownModal());
      if (adminScorecardAddButton) adminScorecardAddButton.addEventListener("click", openScorecardCreateModal);
      const adminModal = document.getElementById("admin-modal");
      if (adminModal) {
        adminModal.addEventListener("click", handleAdminModalClick);
        adminModal.addEventListener("input", handleAdminModalInput);
        adminModal.addEventListener("submit", handleAdminModalSubmit);
        adminModal.addEventListener("mousedown", handleAdminModalMouseDown);
        adminModal.addEventListener("focusin", handleAdminModalFocusIn);
        adminModal.addEventListener("focusout", handleAdminModalFocusOut);
        adminModal.addEventListener("change", handleAdminModalChange);
      }
      document.addEventListener("keydown", handleEscapeKey);
      const lightbox = document.getElementById("admin-lightbox");
      if (lightbox) lightbox.addEventListener("click", closeAdminLightbox);
      if (adminCropperOverlay) {
        adminCropperOverlay.addEventListener("click", (event) => {
          if (event.target.closest("[data-action='close-photo-cropper']")) {
            closeCountdownPhotoCropper({ preserveFileInput: false });
          }
        });
      }
      if (adminCropperConfirmButton) {
        adminCropperConfirmButton.addEventListener("click", confirmCountdownPhotoCrop);
      }
      const adminCalPrevBtn = document.getElementById("admin-cal-prev");
      const adminCalNextBtn = document.getElementById("admin-cal-next");
      if (adminCalPrevBtn) adminCalPrevBtn.addEventListener("click", handleAdminCalPrev);
      if (adminCalNextBtn) adminCalNextBtn.addEventListener("click", handleAdminCalNext);
      document.getElementById("admin-cal-refresh-button")?.addEventListener("click", () => loadAdminCalendarMonth({ force: true }));
      document.querySelectorAll("[data-jump-to]").forEach((button) => {
        button.addEventListener("click", () => {
          document.getElementById(button.getAttribute("data-jump-to"))?.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      });
      const adminVersionEl = document.getElementById("admin-version-label");
      if (adminVersionEl) adminVersionEl.textContent = `v${VERSION}`;
      setAdminConfigDependentUiDisabled(true);
      updateAdminLastSyncedLabel();
      adminLastSyncedInterval = window.setInterval(updateAdminLastSyncedLabel, 30000);
      loadAdminTodos();
      loadAdminMealPlan();
      initSettingsListeners();
      if (typeof initAdminOnboarding === "function") {
        initAdminOnboarding();
      }
      ensureAdminHouseholdConfigLoaded()
        .then(() => {
          markAdminLoadSynced();
          loadAdminTodos();
          if (adminScreen === "settings") {
            loadAdminSettings();
          }
          const enabledMealSlots = getAdminEnabledMealSlots();
          if (!enabledMealSlots.includes(adminCurrentMealSlot)) {
            adminCurrentMealSlot = enabledMealSlots[0];
            loadAdminMealPlan();
          } else {
            renderAdminMealSlotTabs();
          }
          if (typeof maybeAutoLaunchAdminOnboarding === "function") {
            maybeAutoLaunchAdminOnboarding();
          }
          handleGoogleCalendarRedirectParam();
        })
        .catch(() => showToast(friendlyLoadMessage()));
      refreshIcons();
    }

    // Google redirects back to /admin?gcal=connected|denied|error after the
    // OAuth consent flow. Show the result, clean the URL so a refresh doesn't
    // re-trigger it, and jump straight to Settings so it's visible.
    function handleGoogleCalendarRedirectParam() {
      const params = new URLSearchParams(window.location.search);
      const gcalParam = params.get("gcal");
      if (!gcalParam) return;

      window.history.replaceState(null, "", window.location.pathname);

      const messages = {
        connected: "Google Calendar connected.",
        denied: "Google Calendar connection was cancelled.",
        error: "Something went wrong connecting Google Calendar. Please try again."
      };
      showToast(messages[gcalParam] || messages.error);

      openAdminSettings();
      if (gcalParam === "connected" && typeof openGoogleCalendarPickerModal === "function") {
        openGoogleCalendarPickerModal();
      }
    }
