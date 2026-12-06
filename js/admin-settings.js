    let activeDisplayPairing = null;
    let displayPairingCountdownId = null;
    let adminDisplayDeviceStatus = null;
    let displayUnpairPending = false;
    let memberInvitePending = false;

    async function loadAdminHouseholdConfig() {
      const client = getSupabaseClient();
      if (!client) {
        throw new Error("Supabase client unavailable");
      }

      const householdId = getAdminHouseholdId();
      const { data, error } = await client
        .from("households")
        .select("assistant_name, color_scheme, google_cal_id, display_settings")
        .eq("id", householdId)
        .single();

      if (error || !data) {
        throw new Error("Failed to load household config");
      }

      const {
        data: memberRows,
        error: memberError
      } = await client.rpc("get_household_members_with_login_status", {
        target_household_id: householdId
      });

      if (memberError) {
        throw new Error("Failed to load household config");
      }

      const ds = normalizeDisplaySettings(data.display_settings);
      ds.members = Array.isArray(data.display_settings?.members) ? data.display_settings.members : [];
      const householdMembers = normalizeHouseholdMembers(memberRows);
      setActiveMealTypeSettings(ds.meal_types);

      adminHouseholdSettings = {
        assistant_name: data.assistant_name || "",
        color_scheme: normalizeTheme(data.color_scheme),
        google_cal_id: data.google_cal_id || "",
        household_members: householdMembers,
        display_settings: ds
      };

      return adminHouseholdSettings;
    }

    function clearDisplayPairingCountdown() {
      if (displayPairingCountdownId !== null) {
        window.clearInterval(displayPairingCountdownId);
        displayPairingCountdownId = null;
      }
    }

    function formatDisplayPairingTimeRemaining(expiresAt) {
      const expiresAtMs = new Date(expiresAt).getTime();
      const remainingMs = expiresAtMs - Date.now();
      if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
        return "Expired";
      }

      const totalSeconds = Math.ceil(remainingMs / 1000);
      const minutes = Math.floor(totalSeconds / 60);
      const seconds = totalSeconds % 60;
      return `${minutes}:${String(seconds).padStart(2, "0")} remaining`;
    }

    function renderDisplayPairingCard() {
      const statusEl = document.getElementById("settings-display-pairing-status");
      const codeEl = document.getElementById("settings-display-pairing-code");
      const expiryEl = document.getElementById("settings-display-pairing-expiry");
      const generateButton = document.getElementById("settings-display-pairing-generate");

      if (!statusEl || !codeEl || !expiryEl) {
        return;
      }

      const hasActiveCode = activeDisplayPairing
        && new Date(activeDisplayPairing.expires_at).getTime() > Date.now();

      if (hasActiveCode) {
        statusEl.textContent = "Active pairing code";
        codeEl.textContent = activeDisplayPairing.code;
        codeEl.hidden = false;
        expiryEl.hidden = false;
        expiryEl.textContent = formatDisplayPairingTimeRemaining(activeDisplayPairing.expires_at);
      } else {
        activeDisplayPairing = null;
        clearDisplayPairingCountdown();
        statusEl.textContent = "No active pairing code";
        codeEl.textContent = "----";
        codeEl.hidden = true;
        expiryEl.hidden = true;
        expiryEl.textContent = "";
      }

      if (generateButton) {
        generateButton.disabled = displayPairingGeneratePending || !adminHouseholdConfigLoaded;
        generateButton.textContent = displayPairingGeneratePending ? "Generating…" : "Generate pairing code";
      }
    }

    function setActiveDisplayPairing(pairing) {
      activeDisplayPairing = pairing && pairing.code ? pairing : null;
      clearDisplayPairingCountdown();
      renderDisplayPairingCard();

      if (activeDisplayPairing) {
        displayPairingCountdownId = window.setInterval(() => {
          const isStillActive = new Date(activeDisplayPairing.expires_at).getTime() > Date.now();
          if (!isStillActive) {
            activeDisplayPairing = null;
          }
          renderDisplayPairingCard();
        }, 1000);
      }
    }

    async function loadActiveDisplayPairing() {
      const client = getSupabaseClient();
      if (!client || !adminHouseholdConfigLoaded) {
        setActiveDisplayPairing(null);
        return;
      }

      const { data, error } = await client
        .from("display_pairings")
        .select("id, code, expires_at")
        .eq("household_id", getAdminHouseholdId())
        .gt("expires_at", new Date().toISOString())
        .order("expires_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error || !data) {
        setActiveDisplayPairing(null);
        return;
      }

      setActiveDisplayPairing(data);
    }

    async function callManageDisplayDevices(action) {
      const client = getSupabaseClient();
      if (!client) return { error: friendlySaveMessage() };

      const { data: sessionData } = await client.auth.getSession();
      const accessToken = sessionData?.session?.access_token;
      if (!accessToken) return { error: friendlySaveMessage() };

      try {
        const response = await fetch(`${SUPABASE_URL}/functions/v1/manage-display-devices`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify({ action })
        });
        const data = await response.json().catch(() => null);
        if (!response.ok) {
          return { error: data?.error || friendlySaveMessage() };
        }
        return data || {};
      } catch {
        return { error: friendlySaveMessage() };
      }
    }

    function renderDisplayDeviceCard() {
      const statusEl = document.getElementById("settings-display-device-status");
      const unpairBtn = document.getElementById("settings-display-device-unpair");
      if (!statusEl || !unpairBtn) return;

      const status = adminDisplayDeviceStatus;

      if (!status || !status.paired) {
        statusEl.textContent = "No display is currently paired.";
        unpairBtn.hidden = true;
        return;
      }

      const lastSeen = formatRelativeTimestamp(status.lastSeenAt, "not yet");
      statusEl.textContent = `A display is paired. Last seen: ${lastSeen}.`;
      unpairBtn.hidden = false;
      unpairBtn.disabled = displayUnpairPending;
      unpairBtn.textContent = displayUnpairPending ? "Unpairing…" : "Unpair this display";
    }

    async function loadDisplayDeviceStatus() {
      const result = await callManageDisplayDevices("status");
      adminDisplayDeviceStatus = result.error ? null : result;
      renderDisplayDeviceCard();
    }

    function openUnpairDisplayConfirm() {
      openAdminModal("Unpair this display?", `
        <p class="admin-field-hint">The tablet will show its pairing screen next time it checks in (usually within a few minutes, or as soon as you wake it). You'll need a fresh pairing code to reconnect it.</p>
        <div class="admin-actions admin-actions--end">
          <button type="button" class="admin-button admin-button--secondary" id="display-unpair-cancel">Cancel</button>
          <button type="button" class="admin-button admin-button--danger" id="display-unpair-confirm">Unpair</button>
        </div>
      `);

      document.getElementById("display-unpair-cancel")?.addEventListener("click", closeAdminModal);
      document.getElementById("display-unpair-confirm")?.addEventListener("click", async (event) => {
        const btn = event.currentTarget;
        btn.disabled = true;
        btn.textContent = "Unpairing…";
        displayUnpairPending = true;
        renderDisplayDeviceCard();
        const result = await callManageDisplayDevices("unpair");
        displayUnpairPending = false;
        closeAdminModal();
        if (result.error) {
          showToast(friendlySaveMessage());
          renderDisplayDeviceCard();
          return;
        }
        showToast("Display unpaired.");
        await loadDisplayDeviceStatus();
      });
    }

    function renderSettingsMembersList(members) {
      const list = document.getElementById("settings-members-list");
      if (!list) return;

      if (!members || members.length === 0) {
        list.innerHTML = `<p class="admin-panel-note" style="margin:0">No members yet. Add one below.</p>`;
        return;
      }

      list.innerHTML = members.map((m, i) => `
        ${pendingMemberRemovalIndex === i && !m.has_linked_login ? `
          <div class="admin-settings-member-row admin-settings-member-row--confirm" data-member-index="${i}">
            <span class="admin-settings-member-confirm-text">Remove ${escapeHtml(m.display_name)}?</span>
            <div class="admin-settings-member-actions">
              <button type="button" class="admin-button admin-button--danger admin-button--small" data-member-confirm="${i}"${membersSavePending ? " disabled" : ""}>Confirm</button>
              <button type="button" class="admin-button admin-button--secondary admin-button--small" data-member-cancel="${i}"${membersSavePending ? " disabled" : ""}>Cancel</button>
            </div>
          </div>
        ` : `
          <div class="admin-settings-member-row" data-member-index="${i}">
            <span class="admin-settings-member-color"${(() => { const token = resolvePersonColorToken(m.color); return token ? ` style="--person-color: var(--${token})"` : ""; })()}></span>
            <span class="admin-settings-member-name">${escapeHtml(m.display_name)}</span>
            <div class="admin-settings-member-actions">
              <span class="admin-pill${m.has_linked_login ? " admin-pill--member" : ""}">${m.invite_pending ? "Invite sent" : (m.has_linked_login ? "Has login" : "No login")}</span>
              ${m.invite_pending ? `
                <button type="button" class="admin-button admin-button--secondary admin-button--small" data-member-resend="${i}"${membersSavePending || memberInvitePending ? " disabled" : ""}>Resend</button>
              ` : ""}
              ${m.has_linked_login ? "" : `
                <button type="button" class="admin-button admin-button--secondary admin-button--small" data-member-invite="${i}"${membersSavePending || memberInvitePending ? " disabled" : ""}>Invite</button>
                <button type="button" class="admin-settings-member-remove" data-member-remove="${i}" aria-label="Remove ${escapeHtml(m.display_name)}"${membersSavePending ? " disabled" : ""}>
                  <i data-lucide="x"></i>
                </button>
              `}
            </div>
          </div>
        `}
      `).join("");

      refreshIcons();
    }

    function renderSettingsScreenOrder(screenOrder) {
      const list = document.getElementById("settings-screen-order");
      if (!list) return;

      const ds = adminHouseholdSettings.display_settings || {};
      const configurableScreens = getAdminConfigurableScreens();
      const activeScreens = Array.isArray(ds.active_screens) ? ds.active_screens : configurableScreens;
      const normalizedOrder = normalizeAdminScreenOrder(screenOrder);

      list.innerHTML = normalizedOrder.map((name, i) => {
        const isActive = activeScreens.includes(name);
        return `
          <li class="admin-settings-order-item${isActive ? "" : " is-inactive"}" data-screen-name="${escapeHtml(name)}">
            <span class="admin-settings-order-item-name">${escapeHtml(SCREEN_LABELS[name] || name)}</span>
            <div class="admin-settings-order-arrows">
              <button type="button" class="admin-settings-order-btn" data-order-dir="up" data-order-index="${i}" aria-label="Move up"${i === 0 ? " disabled" : ""}>
                <i data-lucide="chevron-up"></i>
              </button>
              <button type="button" class="admin-settings-order-btn" data-order-dir="down" data-order-index="${i}" aria-label="Move down"${i === normalizedOrder.length - 1 ? " disabled" : ""}>
                <i data-lucide="chevron-down"></i>
              </button>
            </div>
          </li>
        `;
      }).join("");

      refreshIcons();
    }

    function renderSettingsTimerList(timerIntervals) {
      const list = document.getElementById("settings-timer-list");
      if (!list) return;
      const timerScreenKeys = getAdminTimerScreenKeys();

      list.innerHTML = timerScreenKeys.map((key) => {
        const val = (timerIntervals && timerIntervals[key] != null)
          ? timerIntervals[key]
          : TIMER_DEFAULTS[key];
        return `
          <div class="admin-settings-timer-row">
            <span class="admin-settings-timer-label">${escapeHtml(TIMER_LABELS[key])}</span>
            <input class="admin-settings-timer-input" type="number" min="5" max="600"
              name="timer_${key}" value="${Number(val)}" aria-label="${escapeHtml(TIMER_LABELS[key])} timer">
            <span class="admin-settings-timer-unit">s</span>
          </div>
        `;
      }).join("");
    }

    function loadAdminAccountSettings() {
      const accountNameEl = document.getElementById("settings-account-name");
      const displayNameInput = document.getElementById("settings-display-name");
      const adminTheme = normalizeAdminTheme(adminCurrentUser?.preferences?.admin_theme);

      if (accountNameEl && adminCurrentUser && adminCurrentUser.displayName) {
        accountNameEl.textContent = `Signed in as ${adminCurrentUser.displayName}`;
      } else if (accountNameEl) {
        accountNameEl.textContent = "";
      }

      if (displayNameInput) {
        displayNameInput.value = adminCurrentUser?.displayName || "";
      }

      const themeRadio = document.querySelector(`[name="admin_theme"][value="${adminTheme}"]`);
      if (themeRadio) {
        themeRadio.checked = true;
      }

      updateAdminLastSyncedLabel();
    }

    function loadAdminSettings() {
      loadAdminAccountSettings();

      const ds = adminHouseholdSettings.display_settings || {};
      const configurableScreens = getAdminConfigurableScreens();
      const activeScreens = Array.isArray(ds.active_screens)
        ? ds.active_screens.filter((name) => configurableScreens.includes(name))
        : configurableScreens;
      const screenOrder = normalizeAdminScreenOrder(Array.isArray(ds.screen_order) ? ds.screen_order : configurableScreens);
      const timerIntervals = ds.timer_intervals || {};
      const upcomingDays = ds.upcoming_days || 5;
      const members = getAdminHouseholdMembers();
      const assistantInput = document.getElementById("settings-assistant-name");
      const memberInput = document.getElementById("settings-member-input");
      const calIdInput = document.getElementById("settings-google-cal-id");
      const daysSelect = document.getElementById("settings-upcoming-days");

      [assistantInput, memberInput, calIdInput, daysSelect].forEach((element) => {
        if (element) {
          element.classList.remove("admin-input--skeleton");
        }
      });

      const rsvpCheckbox = document.querySelector("[name='screen_rsvp']");
      const rsvpToggle = rsvpCheckbox?.closest(".admin-settings-toggle");
      const rsvpEnabled = configurableScreens.includes("rsvp");
      if (rsvpCheckbox) {
        rsvpCheckbox.checked = rsvpEnabled && activeScreens.includes("rsvp");
        rsvpCheckbox.disabled = !rsvpEnabled;
      }
      if (rsvpToggle) {
        rsvpToggle.hidden = !rsvpEnabled;
        rsvpToggle.style.display = rsvpEnabled ? "" : "none";
      }

      // Household
      if (assistantInput) assistantInput.value = adminHouseholdSettings.assistant_name || "";

      renderSettingsMembersList(members);

      // Meal Library
      ensureAdminMealLibraryLoaded().then(renderSettingsMealLibraryHint);

      // Active screen checkboxes
      configurableScreens.forEach((name) => {
        const cb = document.querySelector(`[name="screen_${name}"]`);
        if (cb) cb.checked = activeScreens.includes(name);
      });
      enforceMinOneActiveScreen();

      // Meal Plan type checkboxes
      const enabledMealSlots = normalizeMealSlots(ds.meal_slots);
      MEAL_SLOT_ORDER.forEach((slot) => {
        const cb = document.querySelector(`[name="meal_slot_${slot}"]`);
        if (cb) cb.checked = enabledMealSlots.includes(slot);
      });
      enforceMinOneMealSlot();
      renderSettingsMealSlotToggleLabels();

      // Screen order
      renderSettingsScreenOrder(screenOrder);

      // Timers
      renderSettingsTimerList(timerIntervals);

      // Upcoming days
      if (daysSelect) daysSelect.value = String(upcomingDays);

      // Color scheme
      const schemeRadio = document.querySelector(`[name="color_scheme"][value="${normalizeTheme(adminHouseholdSettings.color_scheme)}"]`);
      if (schemeRadio) schemeRadio.checked = true;

      // Google Cal ID
      if (calIdInput) calIdInput.value = adminHouseholdSettings.google_cal_id || "";
      adminCalendarSourceOverride = null;
      loadGoogleCalendarConnectionStatus();

      renderDisplayPairingCard();
      loadActiveDisplayPairing();
      renderDisplayDeviceCard();
      loadDisplayDeviceStatus();
    }

    function updateAdminLastSyncedLabel() {
      const el = document.getElementById("settings-last-synced");
      if (!el) return;
      const label = formatRelativeTimestamp(localStorage.getItem(LAST_SYNCED_KEY), "Never synced");
      el.textContent = label === "Never synced" ? label : `Last synced ${label}`;
    }

    function markAdminLoadSynced() {
      localStorage.setItem(LAST_SYNCED_KEY, new Date().toISOString());
      updateAdminLastSyncedLabel();
    }

    async function refreshAdminData() {
      await Promise.allSettled([
        loadAdminTodos(),
        loadAdminMealPlan(),
        loadAdminCalendarMonth(),
        loadAdminCountdowns({ preserveScroll: true }),
        loadAdminScorecards(),
        loadAdminRsvpScreen(),
        ensureAdminHouseholdConfigLoaded(true).then(() => loadAdminSettings())
      ]);
    }

    async function saveAssistantSection() {
      const client = getSupabaseClient();
      if (!client) {
        showToast(friendlySaveMessage());
        return;
      }
      if (assistantSavePending || !adminHouseholdConfigLoaded) return;

      assistantSavePending = true;
      const saveBtn = document.getElementById("settings-assistant-save");
      if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = "Saving\u2026"; }

      try {
        const nameInput = document.getElementById("settings-assistant-name");
        const newName = nameInput ? nameInput.value.trim() : "";

        const { data, error } = await client
          .from("households")
          .update({ assistant_name: newName || null })
          .eq("id", getAdminHouseholdId())
          .select();

        if (error) {
          showToast(friendlySaveMessage());
        } else if (!data || data.length === 0) {
          showToast(friendlySaveMessage());
        } else {
          adminHouseholdSettings.assistant_name = newName;
          showToast("Assistant name saved.");
        }
      } finally {
        assistantSavePending = false;
        if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = "Save"; }
      }
    }

    async function addHouseholdMember(displayName, successMessage) {
      const client = getSupabaseClient();
      if (!client) {
        showToast(friendlySaveMessage());
        return false;
      }
      if (membersSavePending || !adminHouseholdConfigLoaded) {
        return false;
      }

      membersSavePending = true;
      const addButton = document.getElementById("settings-member-add-btn");
      if (addButton) {
        addButton.disabled = true;
        addButton.textContent = "Saving\u2026";
      }
      renderSettingsMembersList(getAdminHouseholdMembers());

      try {
        const { data, error } = await client
          .from("household_members")
          .insert({
            household_id: getAdminHouseholdId(),
            display_name: displayName,
            color: getNextHouseholdMemberColor(getAdminHouseholdMembers())
          })
          .select("id, display_name, color, is_active, created_at")
          .single();

        if (error) {
          showToast(friendlySaveMessage());
          return false;
        }

        adminHouseholdSettings.household_members = normalizeHouseholdMembers([
          ...getAdminHouseholdMembers(),
          data
        ]).sort((left, right) => left.display_name.localeCompare(right.display_name));
        pendingMemberRemovalIndex = null;
        renderSettingsMembersList(getAdminHouseholdMembers());
        showToast(successMessage);
        return true;
      } finally {
        membersSavePending = false;
        if (addButton) {
          addButton.disabled = false;
          addButton.textContent = "Save";
        }
        renderSettingsMembersList(getAdminHouseholdMembers());
      }
    }

    async function deactivateHouseholdMember(member, successMessage) {
      const client = getSupabaseClient();
      if (!client) {
        showToast(friendlySaveMessage());
        return false;
      }
      if (membersSavePending || !adminHouseholdConfigLoaded || !member?.id) {
        return false;
      }

      membersSavePending = true;
      renderSettingsMembersList(getAdminHouseholdMembers());

      try {
        const { error } = await client
          .from("household_members")
          .update({ is_active: false })
          .eq("id", member.id)
          .eq("household_id", getAdminHouseholdId());

        if (error) {
          showToast(friendlySaveMessage());
          return false;
        }

        adminHouseholdSettings.household_members = getAdminHouseholdMembers().filter((existingMember) => existingMember.id !== member.id);
        pendingMemberRemovalIndex = null;
        renderSettingsMembersList(getAdminHouseholdMembers());
        showToast(successMessage);
        return true;
      } finally {
        membersSavePending = false;
        renderSettingsMembersList(getAdminHouseholdMembers());
      }
    }

    async function saveDisplaySection() {
      const client = getSupabaseClient();
      if (!client) {
        showToast(friendlySaveMessage());
        return;
      }
      if (displaySavePending || !adminHouseholdConfigLoaded) return;

      displaySavePending = true;
      const saveBtn = document.getElementById("settings-display-save");
      if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = "Saving\u2026"; }

      try {
        const configurableScreens = getAdminConfigurableScreens();
        const timerScreenKeys = getAdminTimerScreenKeys();
        // Active screens
        const activeScreens = configurableScreens.filter((name) => {
          const cb = document.querySelector(`[name="screen_${name}"]`);
          return cb && cb.checked;
        });
        // At least one must remain active
        if (activeScreens.length === 0) {
          showToast("At least one screen must stay active.");
          return;
        }

        // Screen order — read from rendered list
        const orderItems = document.querySelectorAll(".admin-settings-order-item");
        const screenOrder = buildPersistedScreenOrder(Array.from(orderItems).map((el) => el.getAttribute("data-screen-name")).filter(Boolean));

        // Timers
        const timerIntervals = {};
        timerScreenKeys.forEach((key) => {
          const input = document.querySelector(`[name="timer_${key}"]`);
          if (input) {
            const val = parseInt(input.value, 10);
            timerIntervals[key] = Number.isNaN(val) ? TIMER_DEFAULTS[key] : Math.min(600, Math.max(5, val));
          } else {
            timerIntervals[key] = TIMER_DEFAULTS[key];
          }
        });

        // Other display settings
        const daysSelect = document.getElementById("settings-upcoming-days");
        const upcomingDays = daysSelect ? Number(daysSelect.value) : 5;

        const schemeRadio = document.querySelector("[name='color_scheme']:checked");
        const colorScheme = schemeRadio ? normalizeTheme(schemeRadio.value) : "light";

        // Meal Plan types
        const mealSlots = MEAL_SLOT_ORDER.filter((slot) => {
          const cb = document.querySelector(`[name="meal_slot_${slot}"]`);
          return cb && cb.checked;
        });
        if (mealSlots.length === 0) {
          showToast("At least one meal type must stay enabled.");
          return;
        }

        const newDs = {
          ...adminHouseholdSettings.display_settings,
          active_screens: activeScreens,
          screen_order: screenOrder,
          timer_intervals: timerIntervals,
          upcoming_days: upcomingDays,
          meal_slots: mealSlots
        };

        const { data, error } = await client
          .from("households")
          .update({ color_scheme: colorScheme, display_settings: newDs })
          .eq("id", getAdminHouseholdId())
          .select();
        if (error) {
          showToast(friendlySaveMessage());
        } else if (!data || data.length === 0) {
          showToast(friendlySaveMessage());
        } else {
          adminHouseholdSettings.display_settings = newDs;
          adminHouseholdSettings.color_scheme = colorScheme;
          showToast("Display settings saved.");
        }
      } finally {
        displaySavePending = false;
        if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = "Save"; }
      }
    }

    // ── Google Calendar (OAuth) ─────────────────────────────────────────
    let adminGoogleCalendarStatus = null;
    // Tracks a source the admin just picked in this visit to Settings, for
    // cases where the underlying data (connection row / public cal ID)
    // doesn't yet disambiguate which option should show as selected. Reset
    // whenever Settings is freshly loaded so it never outlives the session.
    let adminCalendarSourceOverride = null;

    async function callGoogleCalendarConnect(action, payload = {}) {
      // Anything that changes the connection or which calendars are used makes
      // the cached Events-tab calendar list out of date.
      if (action !== "status" && action !== "list_calendars") clearAdminCalCache();
      const client = getSupabaseClient();
      if (!client) return { error: friendlySaveMessage() };

      const { data: sessionData } = await client.auth.getSession();
      const accessToken = sessionData?.session?.access_token;
      if (!accessToken) return { error: friendlySaveMessage() };

      try {
        const response = await fetch(`${SUPABASE_URL}/functions/v1/google-calendar-connect`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify({ action, ...payload })
        });
        const data = await response.json().catch(() => null);
        if (!response.ok) {
          return { error: data?.error || friendlySaveMessage() };
        }
        return data || {};
      } catch {
        return { error: friendlySaveMessage() };
      }
    }

    async function loadGoogleCalendarConnectionStatus() {
      const result = await callGoogleCalendarConnect("status");
      adminGoogleCalendarStatus = result.error ? null : result;
      renderGoogleCalendarSection();
    }

    function renderGoogleCalendarSection() {
      const statusEl = document.getElementById("settings-gcal-status");
      if (!statusEl) return;

      const connectBtn = document.getElementById("settings-gcal-connect");
      const reconnectBtn = document.getElementById("settings-gcal-reconnect");
      const disconnectBtn = document.getElementById("settings-gcal-disconnect");
      const manageBtn = document.getElementById("settings-gcal-manage");
      const privacyField = document.getElementById("settings-gcal-privacy-field");
      const privacySelect = document.getElementById("settings-gcal-privacy");
      const calendarsSummary = document.getElementById("settings-gcal-calendars-summary");
      const status = adminGoogleCalendarStatus;

      const activeSource = adminCalendarSourceOverride || (status && status.connected ? "private" : "public");
      const publicRadio = document.querySelector('[name="calendar_source"][value="public"]');
      const privateRadio = document.querySelector('[name="calendar_source"][value="private"]');
      if (publicRadio) publicRadio.checked = activeSource === "public";
      if (privateRadio) privateRadio.checked = activeSource === "private";
      const publicSection = document.getElementById("settings-calendar-public-section");
      const privateSection = document.getElementById("settings-calendar-private-section");
      const integrationsSaveBtn = document.getElementById("settings-integrations-save");
      if (publicSection) publicSection.hidden = activeSource !== "public";
      if (privateSection) privateSection.hidden = activeSource !== "private";
      if (integrationsSaveBtn) integrationsSaveBtn.hidden = activeSource !== "public";

      if (!status || !status.connected) {
        statusEl.textContent = "Not connected.";
        if (connectBtn) connectBtn.hidden = false;
        if (reconnectBtn) reconnectBtn.hidden = true;
        if (disconnectBtn) disconnectBtn.hidden = true;
        if (manageBtn) manageBtn.hidden = true;
        if (privacyField) privacyField.hidden = true;
        if (calendarsSummary) calendarsSummary.hidden = true;
        return;
      }

      if (status.status === "needs_reauth") {
        statusEl.textContent = `Connection to ${status.google_account_email || "your Google account"} needs to be renewed.`;
        if (connectBtn) connectBtn.hidden = true;
        if (reconnectBtn) reconnectBtn.hidden = false;
        if (disconnectBtn) disconnectBtn.hidden = false;
        if (manageBtn) manageBtn.hidden = true;
        if (privacyField) privacyField.hidden = true;
        if (calendarsSummary) calendarsSummary.hidden = true;
        return;
      }

      statusEl.textContent = `Account: ${status.google_account_email || "your Google account"}`;
      if (connectBtn) connectBtn.hidden = true;
      if (reconnectBtn) reconnectBtn.hidden = true;
      if (disconnectBtn) disconnectBtn.hidden = false;
      if (manageBtn) manageBtn.hidden = false;
      if (privacyField) privacyField.hidden = false;
      if (privacySelect) privacySelect.value = status.private_events_mode || "busy";

      const calendars = Array.isArray(status.selected_calendars) ? status.selected_calendars : [];
      if (calendarsSummary) {
        calendarsSummary.hidden = false;
        calendarsSummary.textContent = calendars.length
          ? `Calendars: ${calendars.map((cal) => cal.summary || cal.id).join(", ")}`
          : "Connected, but no calendars picked yet.";
      }
    }

    async function handleGoogleCalendarConnectClick(event) {
      const btn = event.currentTarget;
      const originalText = btn.textContent;
      btn.disabled = true;
      btn.textContent = "Connecting…";

      const result = await callGoogleCalendarConnect("start");

      if (result.error || !result.url) {
        showToast(friendlySaveMessage());
        btn.disabled = false;
        btn.textContent = originalText;
        return;
      }

      // Full-page navigation to Google's consent screen. Google redirects
      // back to /admin?gcal=... when the flow finishes (see startAdminUI()).
      window.location.href = result.url;
    }

    function openGoogleCalendarDisconnectConfirm() {
      openAdminModal("Disconnect Google Calendar?", `
        <p class="admin-field-hint">Homeboard will stop showing events from this account on your display. You can reconnect any time.</p>
        <div class="admin-actions admin-actions--end">
          <button type="button" class="admin-button admin-button--secondary" id="gcal-disconnect-cancel">Cancel</button>
          <button type="button" class="admin-button admin-button--danger" id="gcal-disconnect-confirm">Disconnect</button>
        </div>
      `);

      document.getElementById("gcal-disconnect-cancel")?.addEventListener("click", closeAdminModal);
      document.getElementById("gcal-disconnect-confirm")?.addEventListener("click", async (event) => {
        const btn = event.currentTarget;
        btn.disabled = true;
        btn.textContent = "Disconnecting…";
        const result = await callGoogleCalendarConnect("disconnect");
        closeAdminModal();
        if (result.error) {
          showToast(friendlySaveMessage());
          return;
        }
        showToast("Google Calendar disconnected.");
        await loadGoogleCalendarConnectionStatus();
      });
    }

    async function openGoogleCalendarPickerModal() {
      openAdminModal("Choose calendars", `<p class="admin-panel-note">Loading your calendars…</p>`);

      const result = await callGoogleCalendarConnect("list_calendars");
      const modalBody = document.getElementById("admin-modal-body");
      if (!modalBody) return;

      if (result.error === "needs_reauth") {
        modalBody.innerHTML = `
          <p class="admin-field-hint">Your Google connection needs to be renewed before you can pick calendars.</p>
          <div class="admin-actions admin-actions--end">
            <button type="button" class="admin-button admin-button--primary" id="gcal-picker-close">Close</button>
          </div>`;
        document.getElementById("gcal-picker-close")?.addEventListener("click", closeAdminModal);
        await loadGoogleCalendarConnectionStatus();
        return;
      }

      const calendars = Array.isArray(result.calendars) ? result.calendars : [];
      if (!calendars.length) {
        modalBody.innerHTML = `<p class="admin-field-hint">${friendlyLoadMessage()}</p>`;
        return;
      }

      const selectedIds = new Set((adminGoogleCalendarStatus?.selected_calendars || []).map((cal) => cal.id));

      modalBody.innerHTML = `
        <div class="admin-settings-toggle-list">
          ${calendars.map((cal) => `
            <label class="admin-settings-toggle">
              <input type="checkbox" name="gcal_pick" value="${escapeHtml(cal.id)}" data-summary="${escapeHtml(cal.summary || cal.id)}"${selectedIds.has(cal.id) ? " checked" : ""}>
              <span>${escapeHtml(cal.summary || cal.id)}${cal.primary ? " (primary)" : ""}</span>
            </label>
          `).join("")}
        </div>
        <div class="admin-actions admin-actions--end">
          <button type="button" class="admin-button admin-button--secondary" id="gcal-picker-cancel">Cancel</button>
          <button type="button" class="admin-button admin-button--primary" id="gcal-picker-save">Save</button>
        </div>
      `;

      document.getElementById("gcal-picker-cancel")?.addEventListener("click", closeAdminModal);
      document.getElementById("gcal-picker-save")?.addEventListener("click", async (event) => {
        const saveBtn = event.currentTarget;
        const checked = Array.from(modalBody.querySelectorAll("[name='gcal_pick']:checked"));

        if (!checked.length) {
          showToast("Pick at least one calendar.");
          return;
        }

        saveBtn.disabled = true;
        saveBtn.textContent = "Saving…";

        const result = await callGoogleCalendarConnect("select_calendars", {
          calendars: checked.map((el) => ({ id: el.value, summary: el.dataset.summary || el.value }))
        });

        if (result.error) {
          showToast(friendlySaveMessage());
          saveBtn.disabled = false;
          saveBtn.textContent = "Save";
          return;
        }

        closeAdminModal();
        showToast("Calendars saved.");
        await loadGoogleCalendarConnectionStatus();
      });

      refreshIcons();
    }

    async function handleGoogleCalendarPrivacyChange(event) {
      const mode = event.currentTarget.value === "full" ? "full" : "busy";
      const result = await callGoogleCalendarConnect("update_settings", { private_events_mode: mode });
      if (result.error) {
        showToast(friendlySaveMessage());
        return;
      }
      if (adminGoogleCalendarStatus) adminGoogleCalendarStatus.private_events_mode = mode;
    }

    // Switching sources only needs a confirm step when it would actually
    // discard something: disconnecting a real Google connection, or clearing
    // a saved public calendar ID. If there's nothing there yet, just flip.
    function handleCalendarSourceChange(event) {
      const newSource = event.currentTarget.value;

      if (newSource === "public") {
        const hasConnection = Boolean(adminGoogleCalendarStatus && adminGoogleCalendarStatus.connected);
        if (!hasConnection) {
          adminCalendarSourceOverride = "public";
          renderGoogleCalendarSection();
          return;
        }
        // The radio's native click already flipped it to "public" — put it back
        // until the switch is actually confirmed, so closing the modal any way
        // (Cancel, the X button, clicking outside) leaves nothing changed.
        renderGoogleCalendarSection();
        openCalendarSourceSwitchConfirm("public");
      } else {
        const hasPublicId = Boolean(adminHouseholdSettings.google_cal_id && adminHouseholdSettings.google_cal_id.trim());
        if (!hasPublicId) {
          adminCalendarSourceOverride = "private";
          renderGoogleCalendarSection();
          return;
        }
        renderGoogleCalendarSection();
        openCalendarSourceSwitchConfirm("private");
      }
    }

    function openCalendarSourceSwitchConfirm(newSource) {
      if (newSource === "public") {
        openAdminModal("Switch to public calendar?", `
          <p class="admin-field-hint">This disconnects your Google account and stops using it on your display. You can reconnect any time.</p>
          <div class="admin-actions admin-actions--end">
            <button type="button" class="admin-button admin-button--secondary" id="calsource-switch-cancel">Cancel</button>
            <button type="button" class="admin-button admin-button--danger" id="calsource-switch-confirm">Disconnect</button>
          </div>
        `);

        document.getElementById("calsource-switch-cancel")?.addEventListener("click", closeAdminModal);
        document.getElementById("calsource-switch-confirm")?.addEventListener("click", async (event) => {
          const btn = event.currentTarget;
          btn.disabled = true;
          btn.textContent = "Switching…";
          const result = await callGoogleCalendarConnect("disconnect");
          closeAdminModal();
          if (result.error) {
            showToast(friendlySaveMessage());
            renderGoogleCalendarSection();
            return;
          }
          adminCalendarSourceOverride = "public";
          showToast("Switched to public calendar.");
          await loadGoogleCalendarConnectionStatus();
        });
      } else {
        openAdminModal("Switch to private calendar?", `
          <p class="admin-field-hint">This clears your saved public calendar ID. You can add it back any time.</p>
          <div class="admin-actions admin-actions--end">
            <button type="button" class="admin-button admin-button--secondary" id="calsource-switch-cancel">Cancel</button>
            <button type="button" class="admin-button admin-button--primary" id="calsource-switch-confirm">Clear</button>
          </div>
        `);

        document.getElementById("calsource-switch-cancel")?.addEventListener("click", closeAdminModal);
        document.getElementById("calsource-switch-confirm")?.addEventListener("click", async (event) => {
          const btn = event.currentTarget;
          btn.disabled = true;
          btn.textContent = "Switching…";
          const client = getSupabaseClient();
          const { error } = await client
            .from("households")
            .update({ google_cal_id: null })
            .eq("id", getAdminHouseholdId());
          closeAdminModal();
          if (error) {
            showToast(friendlySaveMessage());
            renderGoogleCalendarSection();
            return;
          }
          adminHouseholdSettings.google_cal_id = "";
          const calIdInput = document.getElementById("settings-google-cal-id");
          if (calIdInput) calIdInput.value = "";
          adminCalendarSourceOverride = "private";
          showToast("Switched to private calendar.");
          renderGoogleCalendarSection();
        });
      }
    }

    function initGoogleCalendarSettingsListeners() {
      document.getElementById("settings-gcal-connect")?.addEventListener("click", handleGoogleCalendarConnectClick);
      document.getElementById("settings-gcal-reconnect")?.addEventListener("click", handleGoogleCalendarConnectClick);
      document.getElementById("settings-gcal-disconnect")?.addEventListener("click", openGoogleCalendarDisconnectConfirm);
      document.getElementById("settings-gcal-manage")?.addEventListener("click", openGoogleCalendarPickerModal);
      document.getElementById("settings-gcal-privacy")?.addEventListener("change", handleGoogleCalendarPrivacyChange);
      document.querySelectorAll('[name="calendar_source"]').forEach((radio) => {
        radio.addEventListener("change", handleCalendarSourceChange);
      });
    }
    // ── End Google Calendar (OAuth) ──────────────────────────────────────

    async function saveIntegrationsSection() {
      const client = getSupabaseClient();
      if (!client) {
        showToast(friendlySaveMessage());
        return;
      }
      if (integrationsSavePending || !adminHouseholdConfigLoaded) return;

      integrationsSavePending = true;
      const saveBtn = document.getElementById("settings-integrations-save");
      if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = "Saving\u2026"; }

      try {
        const calIdInput = document.getElementById("settings-google-cal-id");
        const newCalId = calIdInput ? calIdInput.value.trim() : "";

        const { data, error } = await client
          .from("households")
          .update({ google_cal_id: newCalId || null })
          .eq("id", getAdminHouseholdId())
          .select();
        if (error) {
          showToast(friendlySaveMessage());
        } else if (!data || data.length === 0) {
          showToast(friendlySaveMessage());
        } else {
          adminHouseholdSettings.google_cal_id = newCalId;
          showToast("Integration settings saved.");
        }
      } finally {
        integrationsSavePending = false;
        if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = "Save"; }
      }
    }

    async function saveAccountSection() {
      const client = getSupabaseClient();
      if (!client) {
        showToast(friendlySaveMessage());
        return;
      }
      if (accountSavePending || !adminCurrentUser?.id) return;

      accountSavePending = true;
      const saveBtn = document.getElementById("settings-account-save");
      if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = "Saving\u2026"; }

      try {
        const displayNameInput = document.getElementById("settings-display-name");
        const nextDisplayName = displayNameInput ? displayNameInput.value.trim() : "";
        const adminThemeRadio = document.querySelector("[name='admin_theme']:checked");
        const nextAdminTheme = normalizeAdminTheme(adminThemeRadio ? adminThemeRadio.value : "light");
        const nextPreferences = {
          ...(adminCurrentUser?.preferences || {}),
          admin_theme: nextAdminTheme
        };

        const { data, error } = await client
          .from("users")
          .update({
            display_name: nextDisplayName || null,
            preferences: nextPreferences
          })
          .eq("id", adminCurrentUser.id)
          .select("display_name, preferences")
          .single();

        if (error || !data) {
          showToast(friendlySaveMessage());
        } else {
          if (adminCurrentUser?.member_id) {
            if (!nextDisplayName) {
              console.warn("Skipping household member display name sync because the saved account display name is blank.");
            } else {
              try {
                const { error: memberSyncError } = await client
                  .from("household_members")
                  .update({ display_name: nextDisplayName })
                  .eq("id", adminCurrentUser.member_id);

                if (memberSyncError) {
                  console.warn("Failed to sync account display name to household member.", memberSyncError);
                }
              } catch (memberSyncError) {
                console.warn("Failed to sync account display name to household member.", memberSyncError);
              }
            }
          }

          adminCurrentUser = {
            ...adminCurrentUser,
            displayName: data.display_name || "",
            preferences: {
              ...(data.preferences && typeof data.preferences === "object" ? data.preferences : {}),
              admin_theme: normalizeAdminTheme(data.preferences?.admin_theme)
            }
          };
          applyAdminTheme(adminCurrentUser.preferences.admin_theme);
          loadAdminAccountSettings();
          showToast("Account settings saved.");
        }
      } finally {
        accountSavePending = false;
        if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = "Save"; }
      }
    }

    async function generateDisplayPairing() {
      const client = getSupabaseClient();
      if (!client) {
        showToast(friendlySaveMessage());
        return;
      }
      if (displayPairingGeneratePending || !adminHouseholdConfigLoaded) {
        return;
      }

      displayPairingGeneratePending = true;
      renderDisplayPairingCard();

      try {
        const { data: { session } } = await client.auth.getSession();
        const accessToken = session?.access_token || "";

        if (!accessToken) {
          showToast(friendlySaveMessage());
          return;
        }

        const response = await fetch(`${SUPABASE_URL}/functions/v1/generate-pairing-code`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json"
          }
        });

        const data = await response.json().catch(() => null);

        if (!response.ok || !data?.id || !data?.code || !data?.expires_at) {
          showToast(friendlySaveMessage());
          return;
        }

        setActiveDisplayPairing(data);
        showToast("Pairing code generated.");
      } finally {
        displayPairingGeneratePending = false;
        renderDisplayPairingCard();
      }
    }

    let adminSyncing = false;

    async function runAdminSync() {
      if (adminSyncing) return;
      adminSyncing = true;
      const btn = document.getElementById("settings-sync-btn");
      if (btn) btn.classList.add("is-syncing");

      try {
        // Check for service worker updates
        if ("serviceWorker" in navigator) {
          try {
            const registration = await navigator.serviceWorker.getRegistration();
            if (registration) {
              await registration.update();
              if (registration.waiting) {
                navigator.serviceWorker.addEventListener("controllerchange", () => {
                  window.location.reload();
                }, { once: true });
                registration.waiting.postMessage({ type: "SKIP_WAITING" });
                return; // Page will reload
              }
            }
          } catch {
            // SW not available — ignore
          }
        }

        await refreshAdminData();
        markAdminLoadSynced();
        showToast("Sync complete.");
      } finally {
        adminSyncing = false;
        const b = document.getElementById("settings-sync-btn");
        if (b) b.classList.remove("is-syncing");
      }
    }

    const MEMBER_INVITE_ERRORS = {
      invalid_email: "Please enter a valid email address.",
      email_unavailable: "We couldn't invite that email. Try a different address.",
      email_not_configured: "Invites aren't available right now. Please try again later.",
      member_has_login: "This person already has a login.",
      already_joined: "They've already set a password. They can sign in, or use Forgot password."
    };

    async function callInviteHouseholdMember(body) {
      const client = getSupabaseClient();
      if (!client) return { error: friendlySaveMessage() };

      try {
        const { data: sessionData } = await client.auth.getSession();
        const accessToken = sessionData?.session?.access_token;
        if (!accessToken) return { error: friendlySaveMessage() };

        const response = await fetch(`${SUPABASE_URL}/functions/v1/invite-household-member`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify(body)
        });
        const data = await response.json().catch(() => null);
        if (!response.ok) {
          return { error: MEMBER_INVITE_ERRORS[data?.error] || friendlySaveMessage() };
        }
        return data || {};
      } catch {
        return { error: friendlySaveMessage() };
      }
    }

    function openMemberInviteModal(member) {
      openAdminModal(`Invite ${member.display_name}`, `
        <form id="member-invite-form" novalidate>
          <div class="admin-field">
            <label for="member-invite-email">Their email</label>
            <p class="admin-field-hint">We'll email ${escapeHtml(member.display_name)} a link to choose a password. They'll be able to see and change everything in this household, just like you.</p>
            <input id="member-invite-email" class="admin-input" type="email" autocomplete="off" inputmode="email" placeholder="name@example.com" required>
          </div>
          <div class="admin-login-error" id="member-invite-error" hidden role="alert"></div>
          <div class="admin-actions admin-actions--end">
            <button type="button" class="admin-button admin-button--secondary" id="member-invite-cancel">Cancel</button>
            <button type="submit" class="admin-button admin-button--primary" id="member-invite-send">Send invite</button>
          </div>
        </form>
      `);

      document.getElementById("member-invite-cancel")?.addEventListener("click", closeAdminModal);
      const inviteForm = document.getElementById("member-invite-form");
      inviteForm?.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (memberInvitePending) return;
        const emailInput = document.getElementById("member-invite-email");
        const errorEl = document.getElementById("member-invite-error");
        const sendBtn = document.getElementById("member-invite-send");
        const email = String(emailInput?.value || "").trim();

        const showInviteError = (message) => {
          if (!errorEl) return;
          errorEl.textContent = message;
          errorEl.hidden = !message;
        };

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          showInviteError(MEMBER_INVITE_ERRORS.invalid_email);
          return;
        }

        showInviteError("");
        memberInvitePending = true;
        if (sendBtn) {
          sendBtn.disabled = true;
          sendBtn.textContent = "Sending\u2026";
        }

        let result;
        try {
          result = await callInviteHouseholdMember({ action: "invite", member_id: member.id, email });
        } finally {
          memberInvitePending = false;
        }

        if (result.error) {
          showInviteError(result.error);
          if (sendBtn) {
            sendBtn.disabled = false;
            sendBtn.textContent = "Send invite";
          }
          return;
        }

        // The list may have been rebuilt while the request ran (e.g. a member
        // was added), so update the current object for this member.
        const currentMember = getAdminHouseholdMembers().find((m) => m.id === member.id);
        if (currentMember) {
          currentMember.has_linked_login = true;
          currentMember.invite_pending = true;
        }
        // Only close the modal if it's still this invite form, not one the
        // admin opened after cancelling.
        if (inviteForm?.isConnected) closeAdminModal();
        renderSettingsMembersList(getAdminHouseholdMembers());
        showToast(`Invite sent to ${member.display_name}.`);
      });
    }

    async function resendMemberInvite(member) {
      if (memberInvitePending) return;
      memberInvitePending = true;
      renderSettingsMembersList(getAdminHouseholdMembers());
      let result;
      try {
        result = await callInviteHouseholdMember({ action: "resend", member_id: member.id });
      } finally {
        memberInvitePending = false;
        renderSettingsMembersList(getAdminHouseholdMembers());
      }
      if (result.error === MEMBER_INVITE_ERRORS.already_joined) {
        const currentMember = getAdminHouseholdMembers().find((m) => m.id === member.id);
        if (currentMember) currentMember.invite_pending = false;
        renderSettingsMembersList(getAdminHouseholdMembers());
      }
      showToast(result.error || `Invite resent to ${member.display_name}.`);
    }

    function handleSettingsMemberListClick(event) {
      const inviteBtn = event.target.closest("[data-member-invite]");
      if (inviteBtn) {
        const member = getAdminHouseholdMembers()[parseInt(inviteBtn.getAttribute("data-member-invite"), 10)];
        if (member) openMemberInviteModal(member);
        return;
      }

      const resendBtn = event.target.closest("[data-member-resend]");
      if (resendBtn) {
        const member = getAdminHouseholdMembers()[parseInt(resendBtn.getAttribute("data-member-resend"), 10)];
        if (member) resendMemberInvite(member);
        return;
      }

      const removeBtn = event.target.closest("[data-member-remove]");
      if (removeBtn) {
        pendingMemberRemovalIndex = parseInt(removeBtn.getAttribute("data-member-remove"), 10);
        renderSettingsMembersList(getAdminHouseholdMembers());
        return;
      }

      const cancelBtn = event.target.closest("[data-member-cancel]");
      if (cancelBtn) {
        pendingMemberRemovalIndex = null;
        renderSettingsMembersList(getAdminHouseholdMembers());
        return;
      }

      const confirmBtn = event.target.closest("[data-member-confirm]");
      if (!confirmBtn) return;

      const idx = parseInt(confirmBtn.getAttribute("data-member-confirm"), 10);
      const members = getAdminHouseholdMembers();
      const member = members[idx];
      if (!member) {
        return;
      }
      deactivateHouseholdMember(member, `${member.display_name} removed.`);
    }

    async function handleSettingsMemberAdd() {
      const input = document.getElementById("settings-member-input");
      if (!input || membersSavePending) return;
      const name = input.value.trim();
      if (!name) return;

      const members = getAdminHouseholdMembers();
      if (members.some((m) => m.display_name.toLowerCase() === name.toLowerCase())) {
        showToast(`"${name}" is already a member.`);
        return;
      }

      const didSave = await addHouseholdMember(name, `${name} added.`);
      if (didSave) {
        input.value = "";
        input.focus();
      }
    }

    function handleSettingsScreenOrderClick(event) {
      const btn = event.target.closest("[data-order-dir]");
      if (!btn || btn.disabled) return;

      const dir = btn.getAttribute("data-order-dir");
      const idx = parseInt(btn.getAttribute("data-order-index"), 10);
      const ds = adminHouseholdSettings.display_settings;
      const order = normalizeAdminScreenOrder(Array.isArray(ds.screen_order) ? [...ds.screen_order] : [...getAdminConfigurableScreens()]);

      const swapIdx = dir === "up" ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= order.length) return;

      [order[idx], order[swapIdx]] = [order[swapIdx], order[idx]];
      ds.screen_order = order;
      renderSettingsScreenOrder(order);
    }

    function enforceMinOneActiveScreen() {
      const checkboxes = Array.from(document.querySelectorAll("#settings-screen-toggles [type='checkbox']"))
        .filter((cb) => !cb.closest(".admin-settings-toggle")?.hidden);
      const checkedBoxes = checkboxes.filter((cb) => cb.checked);
      checkboxes.forEach((cb) => {
        // Disable the last checked box so the user can't uncheck it
        cb.disabled = checkedBoxes.length === 1 && cb.checked;
      });
    }

    function enforceMinOneMealSlot() {
      const checkboxes = Array.from(document.querySelectorAll("#settings-meal-slot-toggles [type='checkbox']"));
      const checkedBoxes = checkboxes.filter((cb) => cb.checked);
      checkboxes.forEach((cb) => {
        cb.disabled = checkedBoxes.length === 1 && cb.checked;
      });
    }

    function renderSettingsMealSlotToggleLabels() {
      const labels = getAdminMealSlotLabels();
      MEAL_SLOT_ORDER.forEach((slot) => {
        const span = document.querySelector(`#settings-meal-slot-toggles [data-meal-slot-label="${slot}"]`);
        if (span) span.textContent = resolveMealSlotLabel(slot, labels);
      });
    }

    function buildRenameMealSlotsModalHTML() {
      const labels = getAdminMealSlotLabels();
      return `
        <form data-modal-form="meal-slot-labels" novalidate>
          <p class="admin-panel-note" style="margin-top:0">Rename the meal types shown across admin and display. Clear a field to reset it to the default name.</p>
          ${MEAL_SLOT_ORDER.map((slot) => `
            <div class="admin-field">
              <label for="modal-meal-slot-label-${slot}">${escapeHtml(MEAL_SLOT_LABELS[slot])}</label>
              <input id="modal-meal-slot-label-${slot}" name="meal_slot_label_${slot}" type="text" maxlength="30"
                placeholder="${escapeHtml(MEAL_SLOT_LABELS[slot])}" value="${escapeHtml(resolveMealSlotLabel(slot, labels))}" autocomplete="off">
            </div>
          `).join("")}
          <div class="admin-actions">
            <button class="admin-button admin-button--secondary" type="button" data-action="close-modal">Cancel</button>
            <button class="admin-button admin-button--primary" type="submit">Save</button>
          </div>
        </form>
      `;
    }

    function openRenameMealSlotsModal() {
      adminModalType = "meal-slot-labels";
      adminModalContext = null;
      openAdminModal("Rename Meal Types", buildRenameMealSlotsModalHTML());
    }

    async function saveMealSlotLabels(mealSlotLabels) {
      const client = getSupabaseClient();
      if (!client) {
        showToast(friendlySaveMessage());
        return;
      }

      const newDs = {
        ...adminHouseholdSettings.display_settings,
        meal_slot_labels: mealSlotLabels
      };

      const { data, error } = await client
        .from("households")
        .update({ display_settings: newDs })
        .eq("id", getAdminHouseholdId())
        .select();

      if (error || !data || data.length === 0) {
        showToast(friendlySaveMessage());
        return;
      }

      adminHouseholdSettings.display_settings = newDs;
      closeAdminModal();
      renderSettingsMealSlotToggleLabels();
      renderAdminMealSlotTabs();
      showToast("Meal names saved.");
    }

    function handleSettingsScreenToggleChange() {
      // Update state so renderSettingsScreenOrder shows the right active/inactive styling
      const ds = adminHouseholdSettings.display_settings;
      ds.active_screens = getAdminConfigurableScreens().filter((name) => {
        const cb = document.querySelector(`[name="screen_${name}"]`);
        return cb && cb.checked;
      });
      const order = normalizeAdminScreenOrder(Array.isArray(ds.screen_order) ? ds.screen_order : [...getAdminConfigurableScreens()]);
      renderSettingsScreenOrder(order);
      enforceMinOneActiveScreen();
    }

    function initSettingsListeners() {
      const memberList = document.getElementById("settings-members-list");
      if (memberList) memberList.addEventListener("click", handleSettingsMemberListClick);

      const memberAddBtn = document.getElementById("settings-member-add-btn");
      if (memberAddBtn) memberAddBtn.addEventListener("click", handleSettingsMemberAdd);

      const memberInput = document.getElementById("settings-member-input");
      if (memberInput) {
        memberInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") { e.preventDefault(); handleSettingsMemberAdd(); }
        });
      }

      const screenToggles = document.getElementById("settings-screen-toggles");
      if (screenToggles) screenToggles.addEventListener("change", handleSettingsScreenToggleChange);

      const mealSlotToggles = document.getElementById("settings-meal-slot-toggles");
      if (mealSlotToggles) mealSlotToggles.addEventListener("change", enforceMinOneMealSlot);

      const screenOrder = document.getElementById("settings-screen-order");
      if (screenOrder) screenOrder.addEventListener("click", handleSettingsScreenOrderClick);

      const assistantSave = document.getElementById("settings-assistant-save");
      if (assistantSave) assistantSave.addEventListener("click", saveAssistantSection);

      const displaySave = document.getElementById("settings-display-save");
      if (displaySave) displaySave.addEventListener("click", saveDisplaySection);

      const integrationsSave = document.getElementById("settings-integrations-save");
      if (integrationsSave) integrationsSave.addEventListener("click", saveIntegrationsSection);

      initGoogleCalendarSettingsListeners();

      const accountSave = document.getElementById("settings-account-save");
      if (accountSave) accountSave.addEventListener("click", saveAccountSection);

      const pairingGenerate = document.getElementById("settings-display-pairing-generate");
      if (pairingGenerate) pairingGenerate.addEventListener("click", generateDisplayPairing);

      const displayUnpairBtn = document.getElementById("settings-display-device-unpair");
      if (displayUnpairBtn) displayUnpairBtn.addEventListener("click", openUnpairDisplayConfirm);

      const syncBtn = document.getElementById("settings-sync-btn");
      if (syncBtn) syncBtn.addEventListener("click", runAdminSync);

      const mealSlotRenameBtn = document.getElementById("settings-meal-slot-rename-btn");
      if (mealSlotRenameBtn) mealSlotRenameBtn.addEventListener("click", openRenameMealSlotsModal);

      initMealTypeListeners();

      const mealLibraryBtn = document.getElementById("settings-meal-library-btn");
      if (mealLibraryBtn) mealLibraryBtn.addEventListener("click", openMealLibraryModal);

      const logoutBtn = document.getElementById("settings-logout-btn");
      if (logoutBtn) logoutBtn.addEventListener("click", handleSettingsLogout);
    }

    async function handleSettingsLogout() {
      const btn = document.getElementById("settings-logout-btn");
      if (btn) { btn.disabled = true; btn.textContent = "Signing out\u2026"; }
      await doAdminLogout();
      if (btn) { btn.disabled = false; btn.textContent = "Sign out"; }
    }
