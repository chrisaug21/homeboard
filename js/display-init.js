    let lastWeeklyNote = "";
    let displayModeStarted = false;
    let displayPairingListenersInitialized = false;
    let displayLastSyncedIntervalId = null;
    let displayFullSyncIntervalId = null;
    let displayNarrowRefreshIntervalId = null;

    function setDisplayPairingError(message) {
      const errorEl = document.getElementById("display-pairing-error");
      if (!errorEl) {
        return;
      }

      errorEl.textContent = message;
      errorEl.hidden = !message;
    }

    function showDisplayPairingUi() {
      const pairingScreen = document.getElementById("display-pairing-screen");
      const footer = document.getElementById("display-footer");
      if (displayApp) {
        displayApp.dataset.displayState = "pairing";
      }
      if (pairingScreen) {
        pairingScreen.hidden = false;
      }
      if (viewport) {
        viewport.hidden = true;
      }
      if (footer) {
        footer.hidden = true;
      }

      const codeInput = document.getElementById("display-pairing-code");
      if (codeInput) {
        codeInput.value = sanitizeDisplayPairingCode(codeInput.value);
        window.setTimeout(() => codeInput.focus(), 0);
      }
    }

    // Called when a calendar fetch comes back with a rejected device token
    // (see fetchCalendarEventsViaProxy in shared.js). Clears this tablet's
    // saved pairing so it drops back to the pairing screen on its own —
    // the whole point of "unpair" is that this never requires touching the
    // kiosk browser's own settings or storage.
    function handleDisplayDeviceRevoked() {
      try {
        localStorage.removeItem(HOMEBOARD_HOUSEHOLD_STORAGE_KEY);
        localStorage.removeItem(HOMEBOARD_DEVICE_TOKEN_STORAGE_KEY);
      } catch {
        // localStorage unavailable — nothing to clear.
      }
      showDisplayPairingUi();
    }

    function hideDisplayPairingUi() {
      const pairingScreen = document.getElementById("display-pairing-screen");
      const footer = document.getElementById("display-footer");
      if (displayApp) {
        displayApp.dataset.displayState = "paired";
      }
      if (pairingScreen) {
        pairingScreen.hidden = true;
      }
      if (viewport) {
        viewport.hidden = false;
      }
      if (footer) {
        footer.hidden = false;
      }
      setDisplayPairingError("");
    }

    async function handleDisplayPairingSubmit(event) {
      event.preventDefault();

      const submitButton = document.getElementById("display-pairing-submit");
      const codeInput = document.getElementById("display-pairing-code");
      const code = sanitizeDisplayPairingCode(String(codeInput?.value || "").trim());

      if (codeInput && codeInput.value !== code) {
        codeInput.value = code;
      }

      if (code.length !== 4) {
        setDisplayPairingError("Enter the 4-character code from the admin.");
        return;
      }

      if (submitButton) {
        submitButton.disabled = true;
        submitButton.textContent = "Pairing…";
      }
      setDisplayPairingError("");

      try {
        const response = await fetch(`${SUPABASE_URL}/functions/v1/validate-pairing-code`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ code })
        });

        const data = await response.json().catch(() => null);

        if (response.status === 404) {
          setDisplayPairingError("Invalid or expired code. Please generate a new one from the admin.");
          return;
        }

        if (response.status === 429) {
          setDisplayPairingError("Too many attempts. Please wait a few minutes and try again.");
          return;
        }

        if (!response.ok || !data?.household_id || !data?.device_token) {
          setDisplayPairingError("Something went wrong. Please try again.");
          return;
        }

        localStorage.setItem(HOMEBOARD_HOUSEHOLD_STORAGE_KEY, data.household_id);
        setDisplayDeviceToken(data.device_token);

        if (codeInput) {
          codeInput.value = "";
        }
        hideDisplayPairingUi();

        if (displayModeStarted) {
          // Recovering from a mid-session unpair: startDisplayMode() no-ops
          // once already started, and re-running its setup by hand would
          // mean auditing every piece of in-memory display state (cached
          // events, timers, screen offsets, etc.) for reset-safety. A full
          // reload re-initializes everything cleanly, same as a fresh load.
          window.location.reload();
          return;
        }

        startDisplayMode();
      } catch {
        setDisplayPairingError("Something went wrong. Please try again.");
      } finally {
        if (submitButton) {
          submitButton.disabled = false;
          submitButton.textContent = "Pair this display";
        }
      }
    }

    function initDisplayPairingListeners() {
      if (displayPairingListenersInitialized) {
        return;
      }

      const form = document.getElementById("display-pairing-form");
      const codeInput = document.getElementById("display-pairing-code");

      if (codeInput) {
        codeInput.addEventListener("input", () => {
          codeInput.value = sanitizeDisplayPairingCode(codeInput.value);
          if (!document.getElementById("display-pairing-error")?.hidden) {
            setDisplayPairingError("");
          }
        });
      }

      if (form) {
        form.addEventListener("submit", handleDisplayPairingSubmit);
      }

      displayPairingListenersInitialized = true;
    }

    function initDisplayMode() {
      displayApp.hidden = false;
      adminApp.hidden = true;
      const pairingVersionEl = document.getElementById("display-pairing-version");
      if (pairingVersionEl) pairingVersionEl.textContent = `v${VERSION}`;
      initDisplayPairingListeners();

      // Manual escape hatch for a kiosk-locked tablet with no reachable way
      // to clear browser storage: temporarily set the kiosk's start URL to
      // include ?repair=1, let it load once, then switch the start URL back.
      // Same effect as an admin-triggered unpair, just user-triggered.
      if (new URLSearchParams(window.location.search).get("repair") === "1") {
        handleDisplayDeviceRevoked();
        return;
      }

      // A tablet paired before device tokens existed has a household but no
      // token, so it can't load any data and has to be paired again.
      if (!getDisplayHouseholdId() || !getDisplayDeviceToken()) {
        showDisplayPairingUi();
        return;
      }

      hideDisplayPairingUi();
      startDisplayMode();
    }

    function startDisplayMode() {
      if (displayModeStarted) {
        return;
      }

      displayModeStarted = true;
      displayApp.hidden = false;
      adminApp.hidden = true;
      const versionEl = document.getElementById("version-label");
      if (versionEl) versionEl.textContent = `v${VERSION}`;
      updateLastSyncedLabel();
      displayLastSyncedIntervalId = window.setInterval(updateLastSyncedLabel, 30000);
      const syncBtn = document.getElementById("display-sync-btn");
      if (syncBtn) syncBtn.addEventListener("click", runFullSync);
      renderCalendarAndCountdowns();
      renderTodos();
      renderMealsWithData();
      renderScorecardsWithData();
      renderRsvpBoardWithData();
      renderProgress();

      viewport.addEventListener("pointerdown", handlePointerDown, { passive: true });
      viewport.addEventListener("pointermove", handlePointerMove, { passive: true });
      viewport.addEventListener("pointerup", handlePointerUp, { passive: true });
      viewport.addEventListener("pointercancel", handlePointerUp, { passive: true });
      track.addEventListener("transitionend", (event) => {
        if (event.target === track && event.propertyName === "transform") {
          finishScreenTransition();
        }
      });

      navLeft.addEventListener("pointerup", () => manualNavigate("previous"));
      navRight.addEventListener("pointerup", () => manualNavigate("next"));
      displayNav.addEventListener("click", (event) => {
        const button = event.target.closest("[data-display-nav-target]");
        if (!button) return;
        const targetIndex = Number(button.getAttribute("data-display-nav-target"));
        if (Number.isNaN(targetIndex)) return;
        navigateToScreenIndex(targetIndex);
      });
      track.addEventListener("click", (event) => {
        const selectBtn = event.target.closest("[data-action='scorecard-select-player']");
        if (selectBtn) {
          scorecardSelectionById.set(selectBtn.getAttribute("data-scorecard-id"), selectBtn.getAttribute("data-player-name"));
          renderScorecards(cachedScorecards);
          resetAutoRotate("scorecard-select");
          return;
        }

        const adjustBtn = event.target.closest("[data-action='scorecard-display-adjust']");
        if (adjustBtn) {
          adjustDisplayScorecardScore(
            adjustBtn.getAttribute("data-scorecard-id"),
            adjustBtn.getAttribute("data-player-name"),
            Number(adjustBtn.getAttribute("data-increment"))
          );
          return;
        }

        const sharedAdjustBtn = event.target.closest("[data-action='scorecard-display-adjust-selected']");
        if (sharedAdjustBtn) {
          const scorecardId = sharedAdjustBtn.getAttribute("data-scorecard-id");
          const scorecard = cachedScorecards.find((item) => item.id === scorecardId);
          const selectedPlayer = scorecard ? getScorecardSelection(scorecard) : "";
          if (!selectedPlayer) {
            return;
          }
          adjustDisplayScorecardScore(scorecardId, selectedPlayer, Number(sharedAdjustBtn.getAttribute("data-increment")));
          return;
        }

        const endGameBtn = event.target.closest("[data-action='scorecard-display-end-game']");
        if (endGameBtn) {
          endDisplayScorecardGame(endGameBtn.getAttribute("data-scorecard-id"));
          return;
        }

        const undoBtn = event.target.closest("[data-action='scorecard-display-undo']");
        if (undoBtn) {
          undoDisplayScorecardAction(undoBtn.getAttribute("data-scorecard-id"));
          return;
        }

        const bonusRoundBtn = event.target.closest("[data-action='scorecard-display-bonus-round']");
        if (bonusRoundBtn) {
          beginDisplayBonusRound(bonusRoundBtn.getAttribute("data-scorecard-id"));
          return;
        }

      const bonusLockBtn = event.target.closest("[data-action='scorecard-bonus-lock']");
      if (bonusLockBtn) {
        const scorecardId = bonusLockBtn.getAttribute("data-scorecard-id");
        const playerName = bonusLockBtn.getAttribute("data-player-name");
          const input = Array.from(track.querySelectorAll("[data-scorecard-bonus-input]")).find((element) =>
            element.getAttribute("data-scorecard-bonus-input") === `${scorecardId}:${playerName}`
          );
        lockDisplayScorecardBonusWager(scorecardId, playerName, input?.value);
        return;
      }

      const bonusPeekBtn = event.target.closest("[data-action='scorecard-bonus-peek']");
      if (bonusPeekBtn) {
        const target = String(bonusPeekBtn.getAttribute("data-scorecard-bonus-peek-target") || "");
        const [scorecardId, ...playerParts] = target.split(":");
        const playerName = playerParts.join(":");
        if (scorecardId && playerName) {
          triggerDisplayBonusPeek(scorecardId, playerName);
        }
        return;
      }

      const cancelBonusBtn = event.target.closest("[data-action='scorecard-bonus-cancel']");
      if (cancelBonusBtn) {
        cancelDisplayScorecardBonusRound(cancelBonusBtn.getAttribute("data-scorecard-id"));
        return;
      }

      const backRevealBtn = event.target.closest("[data-action='scorecard-bonus-back']");
      if (backRevealBtn) {
        backOutOfDisplayBonusReveal(backRevealBtn.getAttribute("data-scorecard-id"));
        return;
      }

        const revealBtn = event.target.closest("[data-action='scorecard-bonus-reveal']");
        if (revealBtn) {
          revealDisplayScorecardBonusWagers(revealBtn.getAttribute("data-scorecard-id"));
          return;
        }
      });
      track.addEventListener("input", (event) => {
        const bonusInput = event.target.closest("[data-scorecard-bonus-input]");
        if (bonusInput) {
          resetAutoRotate("scorecard-bonus-input");
          const sanitized = sanitizeDisplayBonusWagerInputValue(bonusInput.value);
          if (bonusInput.value !== sanitized) {
            bonusInput.value = sanitized;
          }
          const target = String(bonusInput.getAttribute("data-scorecard-bonus-input") || "");
          const [scorecardId, ...playerParts] = target.split(":");
          const playerName = playerParts.join(":");
          const localBonusState = getDisplayLocalBonusState(scorecardId);
          const scorecard = cachedScorecards.find((item) => item.id === scorecardId);
          const playerId = getScorecardPlayerId(scorecard?.players, playerName);
          if (localBonusState && playerId && !Number.isFinite(Number(localBonusState.wagers[playerId]))) {
            const maxValue = Number(bonusInput.getAttribute("data-scorecard-bonus-max")) || 0;
            const nextError = sanitized !== "" && Number(sanitized) > maxValue
              ? `Max wager: ${formatScorecardScore(maxValue)}`
              : "";
            setDisplayLocalBonusState(scorecardId, {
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
            const peekButton = Array.from(track.querySelectorAll("[data-action='scorecard-bonus-peek']")).find((element) =>
              element.getAttribute("data-scorecard-bonus-peek-target") === target
            );
            if (peekButton) {
              peekButton.disabled = sanitized === "";
            }
            const errorEl = Array.from(track.querySelectorAll("[data-scorecard-bonus-error]")).find((element) =>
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
        if (!bonusResultInput) {
          return;
        }

        resetAutoRotate("scorecard-bonus-result");

        const form = bonusResultInput.closest("form[data-scorecard-bonus-results]");
        if (!form?.hasAttribute("data-scorecard-bonus-editable")) {
          return;
        }
        const scorecardId = String(form?.getAttribute("data-scorecard-bonus-results") || "").trim();
        const localBonusState = getDisplayLocalBonusState(scorecardId);
        if (!localBonusState) {
          return;
        }

        const playerId = String(bonusResultInput.name || "").replace(/^result_/, "");
        if (!playerId) {
          return;
        }

        setDisplayLocalBonusState(scorecardId, {
          ...localBonusState,
          phase: "results",
          results: {
            ...localBonusState.results,
            [playerId]: bonusResultInput.value
          }
        });
        renderScorecards(cachedScorecards);
      });
      track.addEventListener("focusin", (event) => {
        if (
          event.target.closest("[data-scorecard-bonus-input]")
          || event.target.closest("input[name^='result_']")
        ) {
          resetAutoRotate("scorecard-bonus-focus");
        }
      });
      track.addEventListener("submit", (event) => {
        const form = event.target.closest("form[data-scorecard-bonus-results]");
        if (!form) {
          return;
        }

        event.preventDefault();
        const scorecardId = String(form.getAttribute("data-scorecard-bonus-results") || "").trim();
        const scorecard = cachedScorecards.find((item) => item.id === scorecardId);
        const localBonusState = getDisplayLocalBonusState(scorecardId);
        if (!scorecard || !localBonusState || !localBonusState.revealed) {
          return;
        }

        const formData = new FormData(form);
        const wagerResults = {};
        scorecard.players.forEach((player) => {
          wagerResults[player.id] = String(formData.get(`result_${player.id}`) || localBonusState.results[player.id] || "incorrect");
        });
        applyDisplayScorecardBonusResults(scorecardId, wagerResults);
      });
      window.addEventListener("keydown", handleKeydown);

      // On visibility restore (screen wake, tab switch back): run a full sync if the
      // last sync was more than 60 seconds ago. Handles Android timer throttling and
      // ensures dates, todos, and SW version are fresh when the display wakes up.
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState !== "visible") return;
        const lastSynced = localStorage.getItem(LAST_SYNCED_KEY);
        const elapsed = lastSynced ? Date.now() - new Date(lastSynced).getTime() : Infinity;
        if (elapsed >= 60 * 1000) {
          runFullSync();
        }
      });

      // Every 30 min: full sync — fetches todos, meals, config, countdowns, and checks
      // for a new service worker so version updates appear without a manual sync.
      displayFullSyncIntervalId = window.setInterval(runFullSync, 30 * 60 * 1000);

      // Every 5 min: narrow refresh; automatically escalate to wide if 24h have passed.
      // Todos and meals are included so content changes from admin appear within 5 min
      // even between the 15-minute full syncs.
      displayNarrowRefreshIntervalId = window.setInterval(() => {
        if (isSyncing) return;
        const needsWide = (Date.now() - lastWideFetch) >= 24 * 60 * 60 * 1000;
        refreshCalendarData(needsWide);
        renderScorecardsWithData();
        if (!shouldHideRsvpScreen() && track.querySelector(".rsvp-screen")) {
          renderRsvpBoardWithData();
        }
        Promise.allSettled([fetchTodos(), fetchHouseholdMembers()]).then(([todosResult, membersResult]) => {
          if (membersResult.status === "fulfilled") {
            cachedDisplayHouseholdMembers = membersResult.value;
            if (cachedDisplayTodos !== null) {
              renderTodoItems(cachedDisplayTodos);
            }
          } else {
            cachedDisplayHouseholdMembers = null;
            if (cachedDisplayTodos !== null) {
              renderTodoItems(cachedDisplayTodos);
            }
          }
          if (todosResult.status === "fulfilled" && todosResult.value !== null) renderTodoItems(todosResult.value);
        });
        refreshMealsQuietly();
      }, 5 * 60 * 1000);

      // Week navigation — each click resets the rotation timer
      document.getElementById("week-prev").addEventListener("click", () => { weekOffset--; renderCalendar(); resetAutoRotate(); });
      document.getElementById("week-next").addEventListener("click", () => { weekOffset++; renderCalendar(); resetAutoRotate(); });
      document.getElementById("week-today").addEventListener("click", () => { weekOffset = 0; renderCalendar(); resetAutoRotate(); });

      // Month navigation — each click resets the rotation timer
      document.getElementById("month-prev").addEventListener("click", () => { monthOffset--; renderMonthCalendar(); resetAutoRotate(); });
      document.getElementById("month-next").addEventListener("click", () => { monthOffset++; renderMonthCalendar(); resetAutoRotate(); });
      document.getElementById("month-today").addEventListener("click", () => { monthOffset = 0; renderMonthCalendar(); resetAutoRotate(); });

      // Week view: tap/keyboard event card → event detail modal
      function activateCalendarGridItem(e) {
        const card = e.target.closest(".event-card[data-event-title]");
        if (card) {
          openEventDetailModal({
            title: card.dataset.eventTitle,
            time: card.dataset.eventTime,
            location: card.dataset.eventLocation || null,
            description: card.dataset.eventDescription || null,
            isAllDay: card.dataset.eventIsallday === "true"
          }, card.dataset.eventDate);
        }
      }
      document.getElementById("calendar-grid").addEventListener("click", activateCalendarGridItem);
      document.getElementById("calendar-grid").addEventListener("keydown", (e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        if (e.key === " ") e.preventDefault();
        activateCalendarGridItem(e);
      });

      // Month view: tap/keyboard event chip → event detail; tap "+N more" → day detail
      function activateMonthGridItem(e) {
        const eventEl = e.target.closest(".month-event[data-event-title]");
        const morePill = e.target.closest(".month-more-pill");
        if (eventEl) {
          openEventDetailModal({
            title: eventEl.dataset.eventTitle,
            time: eventEl.dataset.eventTime,
            location: eventEl.dataset.eventLocation || null,
            description: eventEl.dataset.eventDescription || null,
            isAllDay: eventEl.dataset.eventIsallday === "true"
          }, eventEl.dataset.eventDate);
          return;
        }
        if (morePill) {
          openDayDetailModal(morePill.dataset.dateKey);
        }
      }
      document.getElementById("month-grid").addEventListener("click", activateMonthGridItem);
      document.getElementById("month-grid").addEventListener("keydown", (e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        if (e.key === " ") e.preventDefault();
        activateMonthGridItem(e);
      });

      // Day detail: tap/keyboard event row → event detail modal (on top)
      function activateDayDetailItem(e) {
        const item = e.target.closest(".day-event-item");
        if (item) {
          openEventDetailModal({
            title: item.dataset.eventTitle,
            time: item.dataset.eventTime,
            location: item.dataset.eventLocation || null,
            description: item.dataset.eventDescription || null,
            isAllDay: item.dataset.eventIsallday === "true"
          }, item.dataset.eventDate);
        }
      }
      document.getElementById("day-detail-body").addEventListener("click", activateDayDetailItem);
      document.getElementById("day-detail-body").addEventListener("keydown", (e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        if (e.key === " ") e.preventDefault();
        activateDayDetailItem(e);
      });

      // Modal close handlers
      document.getElementById("event-detail-close").addEventListener("click", closeEventDetailModal);
      document.getElementById("event-detail-backdrop").addEventListener("click", closeEventDetailModal);
      document.getElementById("todo-detail-close").addEventListener("click", closeTodoDetailModal);
      document.getElementById("todo-detail-backdrop").addEventListener("click", closeTodoDetailModal);
      document.getElementById("day-detail-close").addEventListener("click", closeDayDetailModal);
      document.getElementById("day-detail-backdrop").addEventListener("click", closeDayDetailModal);
      document.getElementById("rsvp-detail-close").addEventListener("click", closeRsvpDetailModal);
      document.getElementById("rsvp-detail-backdrop").addEventListener("click", closeRsvpDetailModal);
      document.getElementById("rsvp-review-close").addEventListener("click", closeRsvpReviewModal);
      document.getElementById("rsvp-review-backdrop").addEventListener("click", closeRsvpReviewModal);
      document.getElementById("scorecard-celebration-overlay").addEventListener("click", (event) => {
        const overlay = document.getElementById("scorecard-celebration-overlay");
        const scorecardId = overlay?.dataset.scorecardId || "";
        if (!scorecardId) {
          return;
        }

        const archiveBtn = event.target.closest("[data-action='scorecard-celebration-archive']");
        const newGameBtn = event.target.closest("#scorecard-celebration-new-game");
        if (displayScorecardArchiveConfirmId === scorecardId && !archiveBtn) {
          clearDisplayScorecardArchiveConfirm();
          syncScorecardCelebrationOverlay();
          return;
        }

        if (newGameBtn) {
          startNextDisplayScorecardGame(scorecardId);
          return;
        }

        if (!archiveBtn) {
          return;
        }

        if (displayScorecardArchiveConfirmId === scorecardId) {
          archiveDisplayScorecard(scorecardId);
          return;
        }

        displayScorecardArchiveConfirmId = scorecardId;
        syncScorecardCelebrationOverlay();
      });

      const declinedTrigger = document.getElementById("rsvp-declined-trigger");
      const pendingTrigger = document.getElementById("rsvp-pending-trigger");
      const reviewTrigger = document.getElementById("rsvp-review-trigger");
      if (declinedTrigger) {
        declinedTrigger.addEventListener("click", () => {
          const parties = cachedWeddingSnapshot?.invitedParties || [];
          const fullDeclines = parties.filter(
            (party) => party.linkedRsvp && party.linkedRsvp.attending === false
          );
          const partialDeclines = parties.filter(
            (party) => party.linkedRsvp
              && party.linkedRsvp.attending === true
              && party.linkedRsvp.guestCount < party.invitedCount
          );
          const declinedItems = [
            ...fullDeclines.map((party) => ({
              name: party.name,
              meta: `${party.invitedCount} guest${party.invitedCount === 1 ? "" : "s"} not attending`
            })),
            ...partialDeclines.map((party) => {
              const declinedCount = party.invitedCount - party.linkedRsvp.guestCount;
              return {
                name: party.name,
                badge: "Partial",
                meta: `${declinedCount} of ${party.invitedCount} guest${party.invitedCount === 1 ? "" : "s"} not attending`
              };
            })
          ];
          const subheader = `${fullDeclines.length} full decline${fullDeclines.length === 1 ? "" : "s"}, ${partialDeclines.length} partial decline${partialDeclines.length === 1 ? "" : "s"}`;
          openRsvpDetailModal("Declined Guests", declinedItems, { subheader });
        });
      }
      if (pendingTrigger) {
        pendingTrigger.addEventListener("click", () => {
          const pendingNames = (cachedWeddingSnapshot?.invitedParties || [])
            .filter((party) => !party.rsvpId)
            .map((party) => party.name);
          openRsvpDetailModal("Pending Parties", pendingNames);
        });
      }
      if (reviewTrigger) {
        reviewTrigger.addEventListener("click", openRsvpReviewModal);
      }

      refreshIcons();
    }
